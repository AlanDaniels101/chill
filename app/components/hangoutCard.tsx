import { View, Text, StyleSheet, Pressable, Alert } from 'react-native';
import { Hangout } from '../../types';
import { useRouter } from 'expo-router';
import { MaterialIcons } from '@expo/vector-icons';
import { formatDistanceToNow, format } from 'date-fns';
import * as Linking from 'expo-linking';
import { hangoutHappened } from '../../utils/repeatHangout';
import { hangoutGoingCount } from '../../utils/hangoutGoing';

interface Props {
    hangout: Hangout;
    onRepeat?: (hangout: Hangout) => void;
}

export default function HangoutCard({ hangout, onRepeat }: Props) {
    const router = useRouter();
    // Poll mode hangouts are not past events - they're actively being planned
    const isPast = hangout.datetimePollInProgress 
        ? false 
        : (hangout.time ? new Date(hangout.time) < new Date() : true);
    const canRepeat = !!onRepeat && hangoutHappened(hangout);
    
    const currentAttendees = hangoutGoingCount(hangout);
    const needsMoreAttendees = currentAttendees < (hangout.minAttendees || 2);

    const isUrl = (text: string): boolean => {
        const trimmed = text.trim();
        return trimmed.startsWith('http://') || 
               trimmed.startsWith('https://') || 
               trimmed.startsWith('maps://');
    };

    const handleLocationPress = () => {
        if (!hangout.location) return;
        
        let urlToOpen = hangout.location.trim();
        
        // Ensure URL has a protocol
        if (!urlToOpen.startsWith('http://') && !urlToOpen.startsWith('https://') && !urlToOpen.startsWith('maps://')) {
            urlToOpen = `https://${urlToOpen}`;
        }
        
        Linking.openURL(urlToOpen).catch(() => {
            Alert.alert('Error', 'Unable to open link');
        });
    };

    return (
        <View
            style={[
                styles.container, 
                isPast && styles.pastContainer,
                !isPast && needsMoreAttendees && styles.tentativeContainer
            ]}
        >
            <Pressable
                style={styles.cardMain}
                onPress={() => {
                    router.push({
                        pathname: "/(tabs)/(groups)/hangout/[id]",
                        params: { id: hangout.id, name: hangout.name }
                    });
                }}
            >
                <MaterialIcons
                    name={isPast ? "event" : "auto-awesome"}
                    size={24}
                    color={isPast ? '#777' : '#ffa726'}
                    style={styles.icon}
                />
                <View style={styles.info}>
                    <View style={styles.nameRow}>
                        <Text
                            style={[
                                styles.name,
                                isPast && { color: '#666' }
                            ]}
                            numberOfLines={2}
                            ellipsizeMode="tail"
                        >
                            {hangout.name || 'NO NAME'}
                        </Text>
                        {!isPast && needsMoreAttendees && (
                            <View style={styles.tentativeBadge}>
                                <Text style={styles.tentativeText}>
                                    Needs {(hangout.minAttendees || 2) - currentAttendees} More
                                </Text>
                            </View>
                        )}
                    </View>
                    <Text style={[
                        styles.time,
                        isPast && { color: '#888' }
                    ]}>
                        {hangout.time 
                            ? (() => {
                                const date = new Date(hangout.time);
                                return isPast 
                                    ? formatDistanceToNow(date, { addSuffix: true })
                                    : format(date, 'PPp');
                            })()
                            : 'Planning a time!'}
                    </Text>
                    {hangout.location && (
                        <View style={styles.locationContainer}>
                            <MaterialIcons 
                                name="location-on" 
                                size={14} 
                                color={isPast ? '#888' : '#666'} 
                                style={styles.locationIcon} 
                            />
                            {isUrl(hangout.location) ? (
                                <Pressable onPress={handleLocationPress}>
                                    <Text style={[
                                        styles.location,
                                        styles.locationLink,
                                        isPast && { color: '#888' }
                                    ]}>
                                        {hangout.location}
                                    </Text>
                                </Pressable>
                            ) : (
                                <Text style={[
                                    styles.location,
                                    isPast && { color: '#888' }
                                ]}>
                                    {hangout.location}
                                </Text>
                            )}
                        </View>
                    )}
                </View>
            </Pressable>
            {canRepeat && (
                <Pressable
                    style={styles.repeatButton}
                    onPress={() => onRepeat?.(hangout)}
                >
                    <MaterialIcons name="replay" size={16} color="#5c8ed6" />
                    <Text style={styles.repeatButtonText}>Do this again</Text>
                </Pressable>
            )}
        </View>
    );
}

const styles = StyleSheet.create({
    container: {
        paddingVertical: 8,
        paddingHorizontal: 16,
        backgroundColor: '#fff',
        borderRadius: 16,
        marginBottom: 12,
        shadowOffset: {
            width: 0,
            height: 3,
        },
        shadowOpacity: 0.15,
        shadowRadius: 8,
        elevation: 6,
        shadowColor: '#000',
    },
    pastContainer: {
        backgroundColor: '#d0d0d0',
        opacity: 0.9,
        shadowColor: '#666',
    },
    tentativeContainer: {
        backgroundColor: '#fff3e0',
        borderWidth: 2,
        borderColor: '#ff9800',
        shadowColor: '#ff9800',
    },
    nameRow: {
        flexDirection: 'row',
        alignItems: 'flex-start',
        gap: 8,
    },
    tentativeBadge: {
        flexShrink: 0,
        backgroundColor: '#ff9800',
        paddingHorizontal: 12,
        paddingVertical: 4,
        borderRadius: 12,
    },
    tentativeText: {
        color: '#fff',
        fontSize: 12,
        fontWeight: 'bold',
        textTransform: 'uppercase',
    },
    cardMain: {
        flexDirection: 'row',
        alignItems: 'center',
    },
    icon: {
        marginRight: 16,
    },
    info: {
        flex: 1,
        minHeight: 60,
        justifyContent: 'center',
    },
    name: {
        flex: 1,
        flexShrink: 1,
        fontSize: 18,
        fontWeight: '600',
        color: '#000',
    },
    time: {
        fontSize: 14,
        color: '#333',
        marginTop: 4,
    },
    locationContainer: {
        flexDirection: 'row',
        alignItems: 'center',
        marginTop: 4,
    },
    locationIcon: {
        marginRight: 4,
    },
    location: {
        fontSize: 12,
        color: '#666',
    },
    locationLink: {
        textDecorationLine: 'underline',
        color: '#5c8ed6',
    },
    repeatButton: {
        flexDirection: 'row',
        alignItems: 'center',
        alignSelf: 'flex-start',
        gap: 6,
        marginTop: 8,
        marginLeft: 40,
        paddingVertical: 6,
        paddingHorizontal: 10,
        backgroundColor: '#e8f0fe',
        borderRadius: 8,
    },
    repeatButtonText: {
        color: '#5c8ed6',
        fontSize: 13,
        fontWeight: '600',
    },
});
