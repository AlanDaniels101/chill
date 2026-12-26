import { Hangout } from '../types';

export type HangoutGuest = {
    id: string;
    name: string;
};

export function hangoutGuestList(guests?: Hangout['guests']): HangoutGuest[] {
    return Object.entries(guests || {}).flatMap(([id, guest]) => {
        const name = typeof guest?.name === 'string' ? guest.name.trim() : '';
        return name ? [{ id, name }] : [];
    });
}

export function hangoutGoingCount(
    hangout?: Pick<Hangout, 'attendees' | 'guests'> | null,
): number {
    const attendees = Object.values(hangout?.attendees || {}).filter(value => value === true).length;
    return attendees + hangoutGuestList(hangout?.guests).length;
}
