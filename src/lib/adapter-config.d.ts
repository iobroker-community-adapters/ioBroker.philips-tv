// Augments the globally declared ioBroker types with everything this adapter adds.
// Keep in sync with `native` in io-package.json and with admin/jsonConfig.json.
declare global {
    namespace ioBroker {
        interface AdapterConfig {
            /** IP address of the TV */
            ip: string;
            /** User created by the pairing process (Android API only), written by `submitPin` */
            apiUser: string;
            /** Password created by the pairing process (Android API only), written by `submitPin` */
            apiPass: string;
            /** Broadcast address for Wake-on-LAN */
            broadcastIp: string;
            /** MAC address of the TV for Wake-on-LAN (upper case), empty = no Wake-on-LAN */
            mac: string;
            /** JointSpace API version: 1, 5 or 6 */
            apiVersion: number;
            /** Only relevant for API v6, v1 and v5 are always "Jointspace" */
            apiType: 'Android' | 'Jointspace';
            /** Poll interval in ms */
            pollingInterval: number;
            /** PIN shown on the TV during pairing - only used by the config dialog */
            pinCode: string;
        }
    }
}

// this is required so the above AdapterConfig is found by TypeScript / type checking
export {};
