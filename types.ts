export type Hangout = {
    id: string;
    name: string;
    group: string;
    createdAt?: number;
    time?: number;
    datetimePollInProgress?: boolean;
    candidateDates?: {
        [timestamp: string]: string;  // timestamp (as string) -> userId who suggested it
    };
    datePollSelections?: {
        [uid: string]: number[];  // User ID to array of selected candidate date timestamps
    };
    attendees?: {
        [uid: string]: boolean;
    };
    guests?: {
        [guestId: string]: {
            name: string;
            createdAt: number;
        };
    };
    minAttendees?: number;
    maxAttendees?: number;
    createdBy?: string;
    createdAnonymously?: boolean;
    location?: string;
    info?: string;  // For additional details, links, etc.
    durationMinutes?: number;
    timeUpdatedBy?: string;  // Set when rescheduling; read by Cloud Functions
    durationUpdatedBy?: string;  // Set when changing duration; read by Cloud Functions
};

export type GroupIcon = {
  type: 'material' | 'image';
  value: string;  // icon name for material, URL for image
};

export type User = {
    id: string;
    name: string;
    fcmToken?: string;
    hasSetName?: boolean;  // Whether user has set their own name (not default)
    profileImage?: string;  // Download URL for the image in Cloud Storage
    groups?: {
        [groupId: string]: boolean;  // Groups the user belongs to
    };
    notificationPreferences?: {
        [groupId: string]: boolean;
    };
    driftDismissals?: {
        [groupId: string]: string;  // Drift cycle key dismissed by this user
    };
};

export type Group = {
    id: string;
    name: string;
    createdAt?: number;
    icon?: GroupIcon;
    info?: string;
    hangouts: {
        [id: string]: boolean;
    };
    admins: {
        [uid: string]: boolean;
    };
    members: {
        [uid: string]: boolean;  // Users who are members of this group
    };
};

