// Data structures returned by the Philips JointSpace / Android TV API
// (philips-tv-api returns most of them untyped)

/** Response of GET /applications */
export interface ApplicationCache {
    version: number;
    applications: Application[];
}

export interface Application {
    /** Application name */
    label: string;
    intent: IntentObject;
    order: number;
    id: string;
    type: string;
}

export interface IntentObject {
    component: {
        packageName: string;
        className: string;
    };
    action: string;
}

/** Response of GET /channeldb/tv/channelLists/all */
export interface TVCache {
    version: number;
    id: string;
    listType: string;
    medium: string;
    operator: string;
    installCountry: string;
    Channel: Channel[];
}

export interface Channel {
    ccid: number;
    preset: string;
    name: string;
    onid: number;
    tsid: number;
    sid: number;
    serviceType: string;
    type: string;
    logoVersion: number;
}

/** Response of GET /activities/tv and payload of POST /activities/tv */
export interface ActiveChannelObject {
    channel: Channel;
    channelList: ChannelList;
}

export interface ChannelList {
    id: string;
    version: string;
}
