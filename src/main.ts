import * as utils from '@iobroker/adapter-core';
import { PhilipsTV } from 'philips-tv-api';
import type { Authentication, Input, PhilipsTVConfig } from 'philips-tv-api';
import type { ActiveChannelObject, ApplicationCache, TVCache } from './lib/types';

/** Argument of PhilipsTV.launchApplication() - the type itself is not exported by philips-tv-api */
type LaunchApplicationPayload = Parameters<PhilipsTV['launchApplication']>[0];
/** Argument of PhilipsTV.launchTVChannel() */
type LaunchTVChannelPayload = Parameters<PhilipsTV['launchTVChannel']>[0];
/** Result of the pairing, stored in `native` */
type PairingCredentials = Pick<ioBroker.AdapterConfig, 'apiUser' | 'apiPass'>;

class PhilipsTvAndroid extends utils.Adapter {
    private tv: PhilipsTV | undefined;
    private pollingInterval = 5_000;
    private authTimestamp: number | undefined;
    private pollTimer: ioBroker.Timeout | undefined;
    private apps: ApplicationCache | undefined;
    private channels: TVCache | undefined;
    private ambilightSupported = false;
    private ambilightPlusHueSupported = false;
    private firstPoll = true;
    private setSourceSupported = false;
    /** false once the TV answered 404 on /powerstate */
    private powerStateSupported = true;

    public constructor(options: Partial<utils.AdapterOptions> = {}) {
        super({
            ...options,
            name: 'philips-tv',
        });
        this.on('ready', () => this.onReady());
        this.on('stateChange', (id, state) => this.onStateChange(id, state));
        this.on('message', obj => this.onMessage(obj));
        this.on('unload', callback => this.onUnload(callback));
    }

    /**
     * Is called when databases are connected and adapter received configuration.
     */
    private onReady(): void {
        if (!this.config.ip) {
            this.log.warn('Please specify ip before starting the adapter');
            return;
        }

        if (this.config.pollingInterval) {
            this.pollingInterval = this.config.pollingInterval;
        }

        // Ensure that v1 and v5 are only selected as Jointspace
        this.config.apiType = this.config.apiVersion === 6 ? this.config.apiType : 'Jointspace';

        this.log.info(`Starting with ip "${this.config.ip}" (API v${this.config.apiVersion} - ${this.config.apiType})`);

        this.subscribeStates('*');

        const auth: Authentication = {
            user: this.config.apiUser,
            pass: this.config.apiPass,
            sendImmediately: false,
        };

        const tvConfig: PhilipsTVConfig = {
            apiVersion: this.config.apiVersion,
            wakeUntilAPIReadyCounter: 100,
            broadcastIP: this.config.broadcastIp,
            wakeOnLanRequests: 1,
            wakeOnLanTimeout: 1_000,
            apiType: this.config.apiType,
        };

        try {
            this.tv = new PhilipsTV(this.config.ip, this.config.mac, auth, tvConfig, 'ioBroker');

            if (!(this.config.apiUser || this.config.apiPass) && this.tv.requiresPairing()) {
                this.log.warn('Please authenticate via the adapter configuration page');
                return;
            }

            this.pollTimer = this.setTimeout(() => {
                this.pollTimer = undefined;
                void this.pollAPI();
            }, this.pollingInterval);
        } catch (e) {
            this.log.error(`Cannot create API client ${this.errorToText(e)}`);
        }
    }

    /**
     * Is called when adapter shuts down - callback has to be called under any circumstances!
     */
    private async onUnload(callback: () => void): Promise<void> {
        try {
            if (this.pollTimer) {
                this.clearTimeout(this.pollTimer);
                this.pollTimer = undefined;
            }

            await this.setStateAsync('settings.power', false, true);
            await this.setStateAsync('info.connection', false, true);
        } catch {
            // ignore
        }
        callback();
    }

    /**
     * Is called if a subscribed state changes
     */
    private async onStateChange(id: string, state: ioBroker.State | null | undefined): Promise<void> {
        if (!state || state.ack) {
            return;
        }
        this.log.debug(`state change ${id}: ${state.val}`);

        const idParts = id.split('.');

        const command = idParts.pop() as string;
        const channel = idParts.pop() as string;

        if (!this.tv) {
            this.log.warn(`Ignoring state change of "${id}", because TV is not ready`);
            return;
        }

        if (channel === 'keys') {
            const keyName = command.charAt(0).toUpperCase() + command.substring(1);
            this.log.debug(`Sending key "${keyName}"`);
            try {
                await this.tv.sendKey(keyName);
            } catch (e) {
                this.log.error(`Could not send key "${keyName}": ${this.errorToText(e)}`);
            }
            return;
        }

        switch (command) {
            case 'power':
                try {
                    if (this.config.mac && state.val) {
                        this.log.debug(`WOL to ${this.config.mac}`);
                        await this.tv.turnOn();
                    } else {
                        await this.tv.setPowerState(state.val as boolean);
                    }
                } catch (e) {
                    this.log.error(`Could not change power state: ${this.errorToText(e)}`);
                }
                break;
            case 'volume':
                try {
                    await this.tv.setVolume(state.val as number);
                } catch (e) {
                    this.log.error(`Could not change volume: ${this.errorToText(e)}`);
                }
                break;
            case 'muted':
                try {
                    await this.tv.setMute(state.val as boolean);
                } catch (e) {
                    this.log.error(`Could not change mute status: ${this.errorToText(e)}`);
                }
                break;
            case 'launchApp': {
                const appName = state.val as string;

                if (!this.apps) {
                    this.log.error(`No apps cached, cannot launch "${appName}"`);
                    return;
                }

                const matchingApp = this.apps.applications.find(entry => entry.label === appName);

                if (matchingApp) {
                    try {
                        // The application object is sent as the TV delivered it (it has no `intent.extras`)
                        await this.tv.launchApplication(matchingApp as unknown as LaunchApplicationPayload);
                    } catch (e) {
                        this.log.error(`Could not launch application "${appName}": ${this.errorToText(e)}`);
                    }
                } else {
                    this.log.error(`Application "${appName}" not found`);
                }
                break;
            }
            case 'launchTvChannel': {
                const channelName = state.val as string;

                if (!this.channels) {
                    this.log.error(`No channels cached, cannot launch "${channelName}"`);
                    return;
                }

                const matchingChannel = this.channels.Channel.find(entry => entry.name === channelName);

                if (matchingChannel) {
                    try {
                        const requestedChannel: Partial<ActiveChannelObject> = { channel: matchingChannel };

                        const currentChannel = (await this.tv.getCurrentTVChannel()) as ActiveChannelObject;
                        requestedChannel.channelList = currentChannel.channelList;

                        await this.tv.launchTVChannel(requestedChannel as unknown as LaunchTVChannelPayload);
                    } catch (e) {
                        this.log.error(`Could not launch TV channel "${channelName}": ${this.errorToText(e)}`);
                    }
                } else {
                    this.log.error(`Channel "${channelName}" not found`);
                }
                break;
            }
            case 'ambilightPlusHueActive':
                try {
                    await this.tv.setAmbilightPlusHueState(state.val as boolean);
                } catch (e) {
                    this.log.error(`Could not change Ambilight + Hue state: ${this.errorToText(e)}`);
                }
                break;
            case 'ambilightActive':
                try {
                    await this.tv.setAmbilightState(state.val as boolean);
                } catch (e) {
                    this.log.error(`Could not change Ambilight state: ${this.errorToText(e)}`);
                }
                break;
            case 'currentAmbilightConfiguration':
                try {
                    await this.tv.sendCustomAmbilightCmd(JSON.parse(state.val as string) as Record<string, unknown>);
                    await this.setForeignStateAsync(id, state.val, true);
                } catch (e) {
                    this.log.error(`Could not set Ambilight configuration: ${this.errorToText(e)}`);
                }
                break;
            case 'hdmiInputGoogleAssistant': {
                const googleAssistantCommand = {
                    intent: {
                        extras: { query: `HDMI ${state.val}` },
                        action: 'Intent {  act=android.intent.action.ASSIST cmp=com.google.android.katniss/com.google.android.apps.tvsearch.app.launch.trampoline.SearchActivityTrampoline flg=0x10200000 }',
                        component: {
                            packageName: 'com.google.android.katniss',
                            className:
                                'com.google.android.apps.tvsearch.app.launch.trampoline.SearchActivityTrampoline',
                        },
                    },
                };

                try {
                    await this.tv.launchApplication(googleAssistantCommand);
                } catch (e) {
                    this.log.error(`Could not set HDMI input via Google assistant: ${this.errorToText(e)}`);
                }
                break;
            }
            case 'hdmiInput': {
                try {
                    await this.tv.setSource(state.val as Input);
                } catch (e) {
                    this.log.error(`Could not set HDMI input: ${this.errorToText(e)}`);
                }
                break;
            }
            default:
                this.log.warn(`No command implemented for stateChange of "${id}"`);
        }
    }

    /**
     * Handle messages send to this instance
     *
     * @param obj the message object
     */
    private async onMessage(obj: ioBroker.Message): Promise<void> {
        if (
            !obj.message ||
            typeof obj.message !== 'object' ||
            !('data' in obj.message) ||
            typeof obj.message.data !== 'string'
        ) {
            this.sendTo(
                obj.from,
                obj.command,
                { error: `Unknown message payload for "${obj.command}": ${JSON.stringify(obj.message)}` },
                obj.callback,
            );
            return;
        }

        if (obj.command === 'pairing') {
            try {
                await this.startPairing(obj.message.data);
            } catch (e) {
                const message = (e as Error).message;
                if (message === 'ETIMEDOUT') {
                    this.sendTo(obj.from, obj.command, { error: 'Timeout' }, obj.callback);
                } else {
                    this.sendTo(obj.from, obj.command, { error: message }, obj.callback);
                }
                // answer only once: the error is the response
                return;
            }
        } else if (obj.command === 'submitPin') {
            if (!this.authTimestamp) {
                this.sendTo(
                    obj.from,
                    obj.command,
                    { error: 'You need to request pairing before you can enter the PIN code' },
                    obj.callback,
                );
                return;
            }
            let credentials: PairingCredentials | undefined;
            try {
                credentials = await this.performAuthentication(this.authTimestamp, obj.message.data);
            } catch (e) {
                this.sendTo(obj.from, obj.command, { error: this.errorToText(e) }, obj.callback);
                return;
            }
            if (credentials) {
                // The config dialog takes the credentials into the form (`useNative`) and asks to save it, so
                // they are stored together with the IP address, which may not have been saved yet
                this.sendTo(obj.from, obj.command, { native: credentials, saveConfig: true }, obj.callback);
                // Store them directly too, so they are kept even if the dialog is closed without saving.
                // This restarts the instance, so it comes after the answer.
                await this.storeCredentials(credentials);
                return;
            }
        }

        this.sendTo(obj.from, obj.command, {}, obj.callback);
    }

    /**
     * Starts the pairing procedure
     *
     * @param ip address to pair with
     */
    private async startPairing(ip: string): Promise<void> {
        this.log.info('Start pairing process');

        this.tv = new PhilipsTV(ip, undefined, undefined, undefined, 'ioBroker');
        const result = await this.tv.requestPair();
        if (typeof result.timestamp === 'number') {
            this.authTimestamp = result.timestamp;
        }
    }

    /**
     * Performs the authentication with given pin
     *
     * @param timestamp timestamp of pairing request
     * @param pin pin shown on tv
     */
    private async performAuthentication(timestamp: number, pin: string): Promise<PairingCredentials | undefined> {
        if (!this.tv) {
            this.log.warn('Pairing needs to be started before performing authentication');
            return undefined;
        }
        // philips-tv-api declares the timestamp as string, but it ends up as `auth_timestamp` in the JSON payload:
        // keep passing the number exactly as the TV sent it
        const res = await this.tv.authorizePair(timestamp as unknown as string, pin);
        return { apiUser: res.apiUser as string, apiPass: res.apiPass as string };
    }

    /**
     * Writes the credentials of the pairing into the instance object (restarts the instance)
     *
     * @param credentials user and password created by the pairing
     */
    private async storeCredentials(credentials: PairingCredentials): Promise<void> {
        try {
            const instanceObj = await this.getForeignObjectAsync(`system.adapter.${this.namespace}`);
            if (instanceObj) {
                instanceObj.native.apiUser = credentials.apiUser;
                instanceObj.native.apiPass = credentials.apiPass;
                await this.setForeignObjectAsync(`system.adapter.${this.namespace}`, instanceObj);
            }
        } catch (e) {
            this.log.error(`Cannot store the credentials of the pairing: ${this.errorToText(e)}`);
        }
    }

    /**
     * Polls states from API and syncs them to ioBroker
     */
    private async pollAPI(): Promise<void> {
        if (!this.tv) {
            return;
        }

        try {
            const volumeRes = await this.tv.getVolume();
            await this.setStateAsync('settings.volume', volumeRes.current, true);
            await this.setStateAsync('settings.muted', volumeRes.muted, true);

            await this.setStateAsync('settings.power', await this.pollPowerState(this.tv), true);
            await this.setStateChangedAsync('info.connection', true, true);

            if (this.ambilightSupported) {
                const ambiState = await this.tv.getAmbilightState();
                await this.setStateAsync('settings.ambilightActive', ambiState, true);

                const ambiConfig = await this.tv.getCurrentAmbilightConfiguration();
                await this.setStateAsync('settings.currentAmbilightConfiguration', JSON.stringify(ambiConfig), true);
            }

            if (this.ambilightPlusHueSupported) {
                const ambiHueState = await this.tv.getAmbilightPlusHueState();
                await this.setStateAsync('settings.ambilightPlusHueActive', ambiHueState, true);
            }

            if (this.firstPoll) {
                // do this only once per run
                this.firstPoll = false;
                await this.cacheApps();
                await this.cacheChannels();

                // also extend the min/max correctly for volume once
                await this.extendObjectAsync('settings.volume', { common: { min: volumeRes.min, max: volumeRes.max } });
                await this.checkSetSourceSupport();
                await this.checkAmbilightPlusHueSupport();
                await this.checkAmbilightSupport();
                await this.syncSystemInfo();
            }
        } catch (e) {
            const code = (e as NodeJS.ErrnoException).code;
            if (
                code === 'ECONNREFUSED' ||
                code === 'ETIMEDOUT' ||
                code === 'ESOCKETTIMEDOUT' ||
                code === 'EHOSTUNREACH'
            ) {
                this.log.debug('The TV seems to be turned off');
            } else {
                this.log.error(`Could not poll API: ${this.errorToText(e)}`);
            }
            await this.setStateChangedAsync('settings.power', false, true);
            await this.setStateChangedAsync('info.connection', false, true);
        }

        this.pollTimer = this.setTimeout(() => {
            this.pollTimer = undefined;
            void this.pollAPI();
        }, this.pollingInterval);
    }

    /**
     * Reads the power state. Some TVs (e.g. JointSpace API v1) have no `/powerstate` endpoint and answer 404:
     * then the TV counts as on as long as its API answers.
     *
     * @param tv API client
     */
    private async pollPowerState(tv: PhilipsTV): Promise<boolean> {
        if (this.powerStateSupported) {
            try {
                const powerRes = await tv.getPowerState();
                return powerRes.powerstate === 'On';
            } catch (e) {
                if (this.getHttpStatus(e) !== 404) {
                    throw e;
                }
                this.powerStateSupported = false;
                this.log.info('The TV does not report its power state, it is considered on as long as it answers');
            }
        }
        // the volume was read just before, so the API answers
        return true;
    }

    /**
     * Cache apps and ensure object has the cached information
     */
    private async cacheApps(): Promise<void> {
        try {
            this.apps = (await this.tv!.getApplications()) as ApplicationCache;
            const appLabels = this.apps.applications.map(entry => entry.label);
            await this.extendObjectAsync('settings.launchApp', {
                type: 'state',
                common: {
                    role: 'text',
                    name: 'Launch application',
                    type: 'string',
                    read: false,
                    write: true,
                    states: appLabels,
                },
                native: {},
            });

            await this.extendObjectAsync('settings.hdmiInputGoogleAssistant', {
                type: 'state',
                common: {
                    role: 'value',
                    name: 'Switch HDMI input',
                    type: 'number',
                    read: false,
                    write: true,
                },
                native: {},
            });
        } catch (e) {
            this.log.debug(`No app launch support: ${this.errorToText(e)}`);
        }
    }

    /**
     * Cache channels and ensure object has the cached information
     */
    private async cacheChannels(): Promise<void> {
        try {
            this.channels = (await this.tv!.getTVChannels()) as TVCache;
            const channelNames = this.channels.Channel.map(entry => entry.name);
            await this.extendObjectAsync('settings.launchTvChannel', {
                type: 'state',
                common: {
                    role: 'text',
                    name: 'Launch TV channel',
                    type: 'string',
                    read: false,
                    write: true,
                    states: channelNames,
                },
                native: {},
            });
        } catch (e) {
            this.log.debug(`No channel launch support: ${this.errorToText(e)}`);
        }
    }

    /**
     * Checks if the TV supports ambilight, if so the state is created an flag is set
     */
    private async checkAmbilightSupport(): Promise<void> {
        try {
            const ambiHueState = await this.tv!.getAmbilightState();

            await this.extendObjectAsync('settings.ambilightActive', {
                type: 'state',
                common: {
                    role: 'switch',
                    name: 'Ambilight activation status',
                    type: 'boolean',
                    read: true,
                    write: true,
                },
                native: {},
            });

            await this.extendObjectAsync('settings.currentAmbilightConfiguration', {
                type: 'state',
                common: {
                    role: 'json',
                    name: 'Send custom Ambilight command',
                    type: 'string',
                    read: false,
                    write: true,
                    def: '{"styleName":"FOLLOW_VIDEO","isExpert":false,"menuSetting":"GAME"}',
                },
                native: {},
            });

            await this.setStateAsync('settings.ambilightActive', ambiHueState, true);
            this.ambilightSupported = true;
        } catch (e) {
            this.ambilightSupported = false;
            this.log.debug(`No Ambilight plus Hue support: ${this.errorToText(e)}`);
        }
    }

    /**
     * Checks if setSource is supported, creates states and sets flag
     */
    private async checkSetSourceSupport(): Promise<void> {
        try {
            if (await this.tv!.supportsSetSource()) {
                this.setSourceSupported = true;
                await this.extendObjectAsync('settings.hdmiInput', {
                    type: 'state',
                    common: {
                        role: 'text',
                        name: 'Switch source',
                        type: 'string',
                        read: false,
                        write: true,
                        states: ['HDMI 1', 'HDMI 2', 'HDMI 3', 'HDMI 4'],
                    },
                    native: {},
                });
            } else {
                this.setSourceSupported = false;
            }
        } catch (e) {
            this.log.warn(`No "setSource" support: ${this.errorToText(e)}`);
            this.setSourceSupported = false;
        }
    }

    /**
     * Checks if the TV supports ambilight plus Hue, if so the state is created an flag is set
     */
    private async checkAmbilightPlusHueSupport(): Promise<void> {
        try {
            const ambiHueState = await this.tv!.getAmbilightPlusHueState();

            await this.extendObjectAsync('settings.ambilightPlusHueActive', {
                type: 'state',
                common: {
                    role: 'switch',
                    name: 'Ambilight + Hue activation status',
                    type: 'boolean',
                    read: true,
                    write: true,
                },
                native: {},
            });

            await this.setStateAsync('settings.ambilightPlusHueActive', ambiHueState, true);
            this.ambilightPlusHueSupported = true;
        } catch (e) {
            this.ambilightPlusHueSupported = false;
            this.log.debug(`No Ambilight plus Hue support: ${this.errorToText(e)}`);
        }
    }

    private async syncSystemInfo(): Promise<void> {
        try {
            const res = await this.tv!.info();
            await this.extendForeignObjectAsync(this.namespace, {
                // @ts-expect-error we are allowed to create this as device
                type: 'device',
                common: {
                    name: res.name,
                },
                native: res,
            });
        } catch (e) {
            this.log.error(`Could not synchronize system information: ${this.errorToText(e)}`);
        }
    }

    /**
     * philips-tv-api rejects with the response object of `request` if the TV answers with a status other than 200
     *
     * @param error any kind of thrown error
     */
    private getHttpStatus(error: unknown): number | undefined {
        if (error && typeof error === 'object' && 'statusCode' in error && typeof error.statusCode === 'number') {
            return error.statusCode;
        }
        return undefined;
    }

    /**
     * Checks if a real error was thrown and returns message, else it stringifies
     *
     * @param error any kind of thrown error
     */
    private errorToText(error: unknown): string {
        if (error instanceof Error) {
            return error.message;
        }
        const status = this.getHttpStatus(error);
        if (status !== undefined) {
            // the whole response object of `request` (body, headers, request) is far too long for the log
            const url = (error as { request?: { uri?: { href?: string } } }).request?.uri?.href;
            return url ? `HTTP status ${status} from ${url}` : `HTTP status ${status}`;
        }
        return JSON.stringify(error);
    }
}

if (require.main !== module) {
    // Export the constructor in compact mode
    module.exports = (options: Partial<utils.AdapterOptions> | undefined) => new PhilipsTvAndroid(options);
} else {
    // otherwise start the instance directly
    (() => new PhilipsTvAndroid())();
}
