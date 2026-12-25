import React from 'react';
import { useLocalSearchParams, useRouter, Stack } from 'expo-router'
import { useEffect, useState, useMemo, useCallback, useRef } from 'react'
import { Text, View, StyleSheet, Pressable, Image, Alert, ScrollView, TextInput, Linking, Platform, PlatformColor } from 'react-native'
import { useFocusEffect } from "expo-router/react-navigation"
import { Group, Hangout, GroupIcon, User } from '../../../../types'
import { useAuth } from '../../../../ctx'
import { getDatabase } from '@react-native-firebase/database';
import HangoutCard from '../../../components/hangoutCard';
import IconSelector from '../../../components/IconSelector';
import { MaterialIcons } from '@expo/vector-icons';
import AddMemberModal from '../../../components/AddMemberModal';
import CreateHangoutModal from '../../../components/CreateHangoutModal';
import NotificationToggle from '../../../components/NotificationToggle';
import UserAvatar from '../../../components/UserAvatar';
import Linkify from 'react-native-linkify';
import { driftMessage, getDriftStatus } from '../../../../utils/drift';
import { HangoutPrefill, repeatHangoutPrefill } from '../../../../utils/repeatHangout';

// A member whose profile could not be read still needs a row in the list, but
// admins shouldn't be able to act on someone they cannot identify.
type MemberProfile = User & { unresolved?: boolean };

function firstParam(value: string | string[] | undefined): string | undefined {
    return Array.isArray(value) ? value[0] : value;
}

const loadedHeaderImages = new Set<string>();

function GroupHeaderTitle({
    name,
    icon,
    imageCached,
}: {
    name?: string;
    icon?: GroupIcon;
    imageCached?: boolean;
}) {
    const photoUri = icon?.type === 'image' ? icon.value : undefined;
    const [imageReady, setImageReady] = useState(() =>
        !!photoUri && (imageCached || loadedHeaderImages.has(photoUri))
    );

    useEffect(() => {
        setImageReady(!!photoUri && (imageCached || loadedHeaderImages.has(photoUri)));
    }, [photoUri, imageCached]);

    return (
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
            {photoUri ? (
                <View
                    style={{
                        width: 24,
                        height: 24,
                        borderRadius: 12,
                        backgroundColor: '#5c8ed6',
                        overflow: 'hidden',
                    }}
                >
                    <Image
                        source={{ uri: photoUri }}
                        style={{ width: 24, height: 24, opacity: imageReady ? 1 : 0 }}
                        fadeDuration={0}
                        onLoad={() => {
                            loadedHeaderImages.add(photoUri);
                            setImageReady(true);
                        }}
                    />
                </View>
            ) : (
                <MaterialIcons
                    name={(icon?.type === 'material' ? icon.value : 'groups') as any}
                    size={24}
                    color="#fff"
                />
            )}
            <Text style={{ color: '#fff', fontSize: 18, fontWeight: '600' }}>
                {name || 'Group'}
            </Text>
        </View>
    );
}

function sortHangouts(hangouts: Hangout[]) {
    const now = new Date().getTime();
    return [...hangouts].sort((a, b) => {
        const aTime = a.time;
        const bTime = b.time;
        const aHasTime = !!aTime;
        const bHasTime = !!bTime;
        
        // Hangouts with no time come first
        if (!aHasTime && !bHasTime) return 0; // Both no time, maintain order
        if (!aHasTime) return -1; // a has no time, goes first
        if (!bHasTime) return 1; // b has no time, goes first
        
        // Both have times - check if future or past
        const aIsFuture = aTime > now;
        const bIsFuture = bTime > now;

        // If both are future events or both are past events, sort appropriately
        if (aIsFuture === bIsFuture) {
            if (aIsFuture) {
                // Both future: ascending order (closest first)
                return aTime - bTime;
            } else {
                // Both past: descending order (most recent first)
                return bTime - aTime;
            }
        }
        
        // If one is future and one is past, future comes first
        return aIsFuture ? -1 : 1;
    });
}

export default function GroupPage() {
    const router = useRouter()
    const local = useLocalSearchParams()
    const { id, name, iconType, iconValue, iconCached, openHangout, suggest } = local
    const { userId } = useAuth()
    const initialName = firstParam(name as string | string[] | undefined);
    const imageCached = firstParam(iconCached as string | string[] | undefined) === '1';
    const initialIcon: GroupIcon | undefined = (() => {
        const type = firstParam(iconType as string | string[] | undefined);
        const value = firstParam(iconValue as string | string[] | undefined);
        if (!type || !value) return undefined;
        return { type: type === 'image' ? 'image' : 'material', value };
    })();

    const [loadComplete, setLoadComplete] = useState(false)
    const [group, setGroup] = useState<Group>()
    const [hangouts, setHangouts] = useState<Hangout[]>()
    const [isEditingIcon, setIsEditingIcon] = useState(false);
    const [users, setUsers] = useState<{ [key: string]: MemberProfile }>({});
    const [isAddingMember, setIsAddingMember] = useState(false);
    const [newMemberUid, setNewMemberUid] = useState('');
    const [isCreatingHangout, setIsCreatingHangout] = useState(false);
    const [repeatPrefill, setRepeatPrefill] = useState<HangoutPrefill | null>(null);
    const [createModalKey, setCreateModalKey] = useState(0);

    const openCreateHangoutModal = (prefill: HangoutPrefill | null = null) => {
        setRepeatPrefill(prefill);
        setCreateModalKey((key) => key + 1);
        // Wait for the opening tap to finish so it cannot submit the modal.
        setTimeout(() => setIsCreatingHangout(true), 50);
    };
    const [tentativeInfo, setTentativeInfo] = useState('');
    const [dismissedDriftCycle, setDismissedDriftCycle] = useState<string | null>(null);
    
    const sortedHangouts = useMemo(() => sortHangouts(hangouts || []), [hangouts]);
    const driftStatus = useMemo(
        () => group ? getDriftStatus(group, hangouts || []) : null,
        [group, hangouts]
    );
    const isAdmin = userId && group?.admins?.[userId];
    const openedHangoutRef = useRef<string | null>(null);
    const openedSuggestionRef = useRef(false);

    // Hangout invite links open this group first so it sits under the hangout
    // in the stack; then we push the event once this screen is mounted.
    useEffect(() => {
        const hangoutId = firstParam(openHangout as string | string[] | undefined);
        if (!hangoutId || openedHangoutRef.current === hangoutId) {
            return;
        }
        openedHangoutRef.current = hangoutId;
        router.push(`/(tabs)/(groups)/hangout/${hangoutId}`);
    }, [openHangout, router]);

    useEffect(() => {
        const shouldSuggest = firstParam(suggest as string | string[] | undefined) === '1';
        if (shouldSuggest && !openedSuggestionRef.current) {
            openedSuggestionRef.current = true;
            openCreateHangoutModal(null);
        }
    }, [suggest]);

    useEffect(() => {
        if (!userId || !id) {
            setDismissedDriftCycle(null);
            return;
        }
        const dismissalRef = getDatabase()
            .ref(`/users/${userId}/driftDismissals/${id}`);
        const onDismissal = (snapshot: any) => {
            setDismissedDriftCycle(
                typeof snapshot.val() === 'string' ? snapshot.val() : null
            );
        };
        dismissalRef.on('value', onDismissal);
        return () => dismissalRef.off('value', onDismissal);
    }, [id, userId]);

    const dismissDriftNudge = async () => {
        if (!userId || !driftStatus?.cycleKey) return;
        await getDatabase()
            .ref(`/users/${userId}/driftDismissals/${id}`)
            .set(driftStatus.cycleKey);
    };

    const cancelEditing = useCallback(() => {
        setIsEditingIcon(false);
        setGroup((prev) => {
            if (!prev) return prev;
            return { ...prev, name: (name as string) || prev.name };
        });
        setTentativeInfo(group?.info || '');
    }, [group?.info, name]);

    const loadGroupData = useCallback((isInitialLoad = false) => {
        // Only reset loadComplete on initial load, not when refocusing
        // This prevents flashing when navigating back to the page
        if (isInitialLoad) {
            setLoadComplete(false);
        }

        const groupRef = getDatabase().ref(`/groups/${id}`);
        const usersRef = getDatabase().ref('/users');

        // Set up realtime listener for group and user data
        const onGroupUpdate = async (snapshot: any) => {
            try {
                const val = snapshot.val();
                if (!val) {
                    // Group doesn't exist or we don't have permission to read it
                    router.replace('/(tabs)/(groups)');
                    return;
                }
                
                const group = { id, ...val } as Group;

                // Paint the page as soon as the group node arrives so hangouts
                // and member profiles cannot block the first frame.
                setGroup(group);
                setLoadComplete(true);

                const hangoutIds = Object.keys(group.hangouts || {});
                const promises = hangoutIds.map(id => getDatabase().ref(`/hangouts/${id}`).once('value'));
                const hangoutSnapshots = await Promise.all(promises);
                const hangouts = hangoutSnapshots.map(snap => ({id: snap.key, ...snap.val() } as Hangout));
                setHangouts(hangouts);
                
                // Get all users who are members or admins
                const userIds = new Set([
                    ...Object.keys(group.members || {}),
                    ...Object.keys(group.admins || {})
                ]);
                
                // Fetched child by child because the rules only expose name and
                // profileImage on other users, not the whole node
                const userPromises = Array.from(userIds).map(async uid => {
                    try {
                        // The image is caught separately so losing it never costs
                        // us the name, which matters more to the list
                        const [nameSnapshot, profileImage] = await Promise.all([
                            usersRef.child(uid).child('name').once('value'),
                            usersRef.child(uid).child('profileImage').once('value')
                                .then((snapshot: any) => snapshot.val() || undefined)
                                .catch(() => undefined),
                        ]);
                        return {
                            id: uid,
                            name: nameSnapshot.val() || 'Unknown User',
                            profileImage
                        };
                    } catch (error) {
                        console.error(`Error fetching profile for user ${uid}:`, error);
                        return {
                            id: uid,
                            name: 'Unknown User',
                            unresolved: true
                        };
                    }
                });
                
                const users = Object.fromEntries(
                    (await Promise.all(userPromises)).map(user => [user.id, user])
                );

                setUsers(users);
            } catch (error: any) {
                if (error.code === 'PERMISSION_DENIED') {
                    // Redirect to groups page for permission errors
                    router.replace('/(tabs)/(groups)');
                } else {
                    // For other errors, show error state
                    setLoadComplete(true);
                }
            }
        };

        // Subscribe to changes
        groupRef.on('value', onGroupUpdate);

        // Cleanup listener when component unmounts or refocuses
        return () => {
            groupRef.off('value', onGroupUpdate);
        };
    }, [id, router]);

    // Load data when component mounts
    useEffect(() => {
        const cleanup = loadGroupData(true); // Initial load
        return cleanup;
    }, [loadGroupData]);

    // Refresh data when screen comes into focus (but don't show loading state)
    useFocusEffect(
        useCallback(() => {
            const cleanup = loadGroupData(false); // Refocus - keep existing content visible
            return cleanup;
        }, [loadGroupData])
    );

    const handleDeleteGroup = async () => {
        if (!group || !userId) return;
        
        Alert.alert(
            "Delete Group",
            "Are you sure you want to delete this group? This action cannot be undone.",
            [
                {
                    text: "Cancel",
                    style: "cancel"
                },
                {
                    text: "Delete",
                    style: "destructive",
                    onPress: async () => {
                        try {
                            await getDatabase().ref(`/groups/${id}`).remove();
                            router.replace('/');
                        } catch (error) {
                            console.error('Error deleting group:', error);
                            Alert.alert('Error', 'Failed to delete the group');
                        }
                    }
                }
            ]
        );
    };

    const handleUpdateIcon = async (newIcon: GroupIcon) => {
        if (!group || !id) return;
        
        try {
            await getDatabase()
                .ref(`/groups/${id}`)
                .update({ icon: newIcon });
            // Update local state but don't close editing mode
            setGroup(prev => prev ? { ...prev, icon: newIcon } : prev);
        } catch (error) {
            console.error('Error updating icon:', error);
            Alert.alert('Error', 'Failed to update group icon');
        }
    };

    const toggleUserAdmin = async (userId: string, isCurrentlyAdmin: boolean) => {
        if (!group?.id) return;
        
        try {
            const updates: { [key: string]: any } = {};
            
            if (isCurrentlyAdmin) {
                // Remove from admins, ensure they're in members
                updates[`/groups/${group.id}/admins/${userId}`] = null;
                updates[`/groups/${group.id}/members/${userId}`] = true;
            } else {
                // Add to admins
                updates[`/groups/${group.id}/admins/${userId}`] = true;
            }
            
            await getDatabase().ref().update(updates);
        } catch (error) {
            console.error('Error toggling admin status:', error);
        }
    };

    const removeMember = async (userId: string) => {
        if (!group?.id) return;
        
        try {
            await getDatabase()
                .ref(`/groups/${group.id}/members/${userId}`)
                .remove();
        } catch (error) {
            console.error('Error removing member:', error);
        }
    };

    const addMember = async () => {
        if (!group?.id || !newMemberUid.trim()) return;
        
        try {
            // Check if user exists by trying to read their name
            const nameSnapshot = await getDatabase()
                .ref(`/users/${newMemberUid}/name`)
                .once('value');
            
            if (!nameSnapshot.exists()) {
                Alert.alert('Error', 'User not found');
                return;
            }

            // Add user to members
            await getDatabase()
                .ref(`/groups/${group.id}/members/${newMemberUid}`)
                .set(true);
            
            setNewMemberUid('');
            setIsAddingMember(false);
        } catch (error) {
            console.error('Error adding member:', error);
            Alert.alert('Error', 'Failed to add member');
        }
    };

    const handleLeaveGroup = async () => {
        if (!group?.id || !userId) return;
        
        // Check if user is the last admin
        const isLastAdmin = isAdmin && 
            Object.keys(group.admins || {}).length === 1 && 
            group.admins[userId];

        if (isLastAdmin) {
            Alert.alert(
                "Cannot Leave Group",
                "You are the last admin. Please make another member an admin before leaving.",
                [{ text: "OK" }]
            );
            return;
        }
        
        Alert.alert(
            "Leave Group",
            "Are you sure you want to leave this group?",
            [
                {
                    text: "Cancel",
                    style: "cancel"
                },
                {
                    text: "Leave",
                    style: "destructive",
                    onPress: async () => {
                        try {
                            // Remove user from members
                            const membersRef = getDatabase().ref(`/groups/${group.id}/members/${userId}`);
                            await membersRef.remove();
                            
                            // Only remove from admins if they are an admin
                            if (group.admins?.[userId]) {
                                const adminsRef = getDatabase().ref(`/groups/${group.id}/admins/${userId}`);
                                await adminsRef.remove();
                            }
                            
                            router.replace('/(tabs)/(groups)');
                        } catch (error) {
                            Alert.alert('Error', 'Failed to leave the group');
                        }
                    }
                }
            ]
        );
    };

    return (
        <View style={styles.container}>
            <Stack.Screen
                options={{
                    title: '',
                    headerTitle: () => (
                        <GroupHeaderTitle
                            name={group?.name ?? initialName}
                            icon={group?.icon ?? initialIcon}
                            imageCached={imageCached}
                        />
                    ),
                    headerRight: Platform.OS === 'android' && isAdmin ? () => (
                        isEditingIcon ? (
                            <Pressable
                                onPress={cancelEditing}
                                style={{ marginRight: 16, padding: 4 }}
                                accessibilityLabel="Cancel editing"
                            >
                                <MaterialIcons name="close" size={24} color="#fff" />
                            </Pressable>
                        ) : (
                            <Pressable
                                onPress={() => setIsEditingIcon(true)}
                                style={{ marginRight: 16, padding: 4 }}
                                accessibilityLabel="Edit group"
                            >
                                <MaterialIcons name="edit" size={24} color="#fff" />
                            </Pressable>
                        )
                    ) : undefined,
                }}
            />
            {loadComplete ? (
            <>
            {Platform.OS === 'ios' && isAdmin ? (
                <Stack.Toolbar placement="right">
                    {isEditingIcon ? (
                        <Stack.Toolbar.Button
                            icon="xmark"
                            onPress={cancelEditing}
                            tintColor={PlatformColor('labelColor')}
                            accessibilityLabel="Cancel editing"
                        />
                    ) : (
                        <Stack.Toolbar.Button
                            icon="pencil"
                            onPress={() => setIsEditingIcon(true)}
                            tintColor={PlatformColor('labelColor')}
                            accessibilityLabel="Edit group"
                        />
                    )}
                </Stack.Toolbar>
            ) : null}
            <ScrollView style={styles.scrollView} contentContainerStyle={styles.scrollContent}>
                {driftStatus?.eligible &&
                    driftStatus.cycleKey !== dismissedDriftCycle && group && (
                    <View style={styles.driftBanner}>
                        <View style={styles.driftBannerCopy}>
                            <MaterialIcons name="wb-sunny" size={22} color="#8a6d3b" />
                            <Text style={styles.driftBannerText}>
                                {driftMessage(group.name, driftStatus)}
                            </Text>
                        </View>
                        <View style={styles.driftBannerActions}>
                            <Pressable
                                style={styles.driftDismissButton}
                                onPress={dismissDriftNudge}
                            >
                                <Text style={styles.driftDismissText}>Not now</Text>
                            </Pressable>
                            <Pressable
                                style={styles.driftSuggestButton}
                                onPress={() => openCreateHangoutModal(null)}
                            >
                                <Text style={styles.driftSuggestText}>Suggest</Text>
                            </Pressable>
                        </View>
                    </View>
                )}
                <Pressable 
                    style={styles.createEventButton}
                    onPress={() => openCreateHangoutModal(null)}
                >
                    <MaterialIcons name="add-circle" size={24} color="#fff" />
                    <Text style={styles.createEventText}>New Hangout!</Text>
                </Pressable>

                {isAdmin && isEditingIcon && (
                    <View style={styles.iconSelector}>
                        <Text style={styles.editLabel}>Group Name</Text>
                        <TextInput
                            style={styles.editInput}
                            value={group?.name || ''}
                            onChangeText={(text) => {
                                if (group) {
                                    setGroup({ ...group, name: text });
                                }
                            }}
                            placeholder="Enter group name"
                        />
                        <Text style={styles.editLabel}>Group Icon</Text>
                        <IconSelector
                            groupId={id as string}
                            selectedIcon={group?.icon || { type: 'material', value: 'groups' }}
                            onSelect={handleUpdateIcon}
                        />
                        <Text style={styles.editLabel}>Group Info</Text>
                        <TextInput
                            style={[styles.editInput, styles.infoInput]}
                            value={tentativeInfo}
                            onChangeText={setTentativeInfo}
                            placeholder="Enter group description, links, or other information"
                            multiline
                            numberOfLines={4}
                        />
                        <View style={styles.editActions}>
                            <Pressable 
                                style={styles.cancelButton}
                                onPress={cancelEditing}
                            >
                                <Text style={styles.cancelButtonText}>Cancel</Text>
                            </Pressable>
                            <Pressable 
                                style={styles.saveButton}
                                onPress={async () => {
                                    if (!group?.id) return;
                                    try {
                                        await getDatabase()
                                            .ref(`/groups/${group.id}`)
                                            .update({ 
                                                icon: group.icon,
                                                name: group.name,
                                                info: tentativeInfo
                                            });
                                        setGroup({ ...group, info: tentativeInfo });
                                        setIsEditingIcon(false);
                                    } catch (error) {
                                        console.error('Error updating group:', error);
                                        Alert.alert('Error', 'Failed to update group');
                                    }
                                }}
                            >
                                <Text style={styles.saveButtonText}>Save</Text>
                            </Pressable>
                        </View>
                    </View>
                )}

                {group?.info && !isEditingIcon && (
                    <View style={styles.infoSection}>
                        <View style={styles.sectionHeader}>
                            <Text style={styles.sectionTitle}>Info</Text>
                            {isAdmin && (
                                <Pressable 
                                    style={styles.infoEditButton}
                                    onPress={() => {
                                        setTentativeInfo(group.info || '');
                                        setIsEditingIcon(true);
                                    }}
                                >
                                    <Text style={styles.editButtonText}>Edit</Text>
                                </Pressable>
                            )}
                        </View>
                        <Linkify 
                            linkStyle={styles.linkText}
                            linkDefault={true}
                        >
                            <Text style={styles.infoText}>
                                {group.info}
                            </Text>
                        </Linkify>
                    </View>
                )}

                <Text style={styles.sectionTitle}>Hangouts</Text>
                <View style={styles.hangoutListContainer}>
                    <ScrollView style={styles.hangoutList} nestedScrollEnabled={true}>
                        {sortedHangouts.map((hangout: Hangout) => (
                            <HangoutCard
                                key={hangout.id}
                                hangout={hangout}
                                onRepeat={group?.members?.[userId] ? (pastHangout) => {
                                    const prefill = repeatHangoutPrefill(pastHangout);
                                    if (!prefill) return;
                                    openCreateHangoutModal(prefill);
                                } : undefined}
                            />
                        ))}
                    </ScrollView>
                </View>

                <View style={styles.section}>
                    <View style={styles.sectionHeader}>
                        <Text style={styles.sectionTitle}>Members</Text>
                        {isAdmin && (
                            <Pressable 
                                style={styles.addButton}
                                onPress={() => setIsAddingMember(true)}
                            >
                                <MaterialIcons name="person-add" size={20} color="#5c8ed6" />
                                <Text style={styles.addButtonText}>Add Member</Text>
                            </Pressable>
                        )}
                    </View>
                    <View style={styles.userList}>
                        <View style={styles.userSection}>
                            <Text style={styles.userSectionTitle}>Admins</Text>
                            <ScrollView style={styles.memberList} nestedScrollEnabled={true}>
                                {group?.admins && Object.keys(group.admins).map(uid => (
                                    <View key={uid} style={styles.userItem}>
                                        <UserAvatar
                                            uri={users[uid]?.profileImage}
                                            badgeIcon="admin-panel-settings"
                                        />
                                        <Text style={styles.userName}>
                                            {users[uid]?.name || 'Loading...'}
                                        </Text>
                                        {isAdmin && uid !== userId && (
                                            <Pressable 
                                                style={styles.adminToggle}
                                                onPress={() => toggleUserAdmin(uid, true)}
                                            >
                                                <Text style={styles.adminToggleText}>Make Member</Text>
                                            </Pressable>
                                        )}
                                    </View>
                                ))}
                            </ScrollView>
                        </View>

                        <View style={styles.userSection}>
                            <Text style={styles.userSectionTitle}>Members</Text>
                            <ScrollView style={styles.memberList} nestedScrollEnabled={true}>
                                {group?.members && Object.keys(group.members)
                                    .filter(uid => !group.admins?.[uid])
                                    .map(uid => (
                                        <View key={uid} style={styles.userItem}>
                                            <UserAvatar uri={users[uid]?.profileImage} />
                                            <Text style={styles.userName}>
                                                {users[uid]?.name || 'Loading...'}
                                            </Text>
                                            {isAdmin && (
                                                <View style={styles.actionButtons}>
                                                    {users[uid] && !users[uid].unresolved && (
                                                        <Pressable 
                                                            style={styles.adminToggle}
                                                            onPress={() => toggleUserAdmin(uid, false)}
                                                        >
                                                            <Text style={styles.adminToggleText}>Make Admin</Text>
                                                        </Pressable>
                                                    )}
                                                    <Pressable 
                                                        style={styles.removeButton}
                                                        onPress={() => removeMember(uid)}
                                                    >
                                                        <MaterialIcons name="remove-circle-outline" size={20} color="#ff4444" />
                                                    </Pressable>
                                                </View>
                                            )}
                                        </View>
                                    ))
                                }
                            </ScrollView>
                        </View>
                    </View>
                </View>

                <NotificationToggle groupId={id as string} />
                
                {group?.members?.[userId] && (
                    <Pressable 
                        style={styles.leaveButton}
                        onPress={handleLeaveGroup}
                    >
                        <Text style={styles.leaveButtonText}>Leave Group</Text>
                    </Pressable>
                )}
                
                {isAdmin && (
                    <Pressable 
                        style={styles.deleteButton}
                        onPress={handleDeleteGroup}
                    >
                        <Text style={styles.deleteButtonText}>Delete Group</Text>
                    </Pressable>
                )}
            </ScrollView>

            <AddMemberModal 
                visible={isAddingMember}
                groupId={group?.id || ''}
                onClose={() => setIsAddingMember(false)}
            />

            <CreateHangoutModal
                key={createModalKey}
                visible={isCreatingHangout}
                onClose={() => {
                    setIsCreatingHangout(false);
                    setRepeatPrefill(null);
                }}
                groupId={id as string}
                prefill={repeatPrefill}
            />
            </>
            ) : null}
        </View>
    )
}

const styles = StyleSheet.create({
    container: {
        flex: 1,
    },
    scrollView: {
        flex: 1,
    },
    scrollContent: {
        padding: 16,
    },
    driftBanner: {
        backgroundColor: '#fff8e6',
        borderColor: '#f0d99a',
        borderWidth: 1,
        borderRadius: 12,
        padding: 16,
        marginHorizontal: 16,
        marginTop: 16,
    },
    driftBannerCopy: {
        flexDirection: 'row',
        alignItems: 'flex-start',
        gap: 10,
    },
    driftBannerText: {
        color: '#604c2f',
        fontSize: 15,
        lineHeight: 21,
        flex: 1,
    },
    driftBannerActions: {
        flexDirection: 'row',
        justifyContent: 'flex-end',
        alignItems: 'center',
        gap: 12,
        marginTop: 12,
    },
    driftDismissButton: {
        paddingVertical: 8,
        paddingHorizontal: 10,
    },
    driftDismissText: {
        color: '#7a6849',
        fontWeight: '500',
    },
    driftSuggestButton: {
        backgroundColor: '#5c8ed6',
        borderRadius: 8,
        paddingVertical: 8,
        paddingHorizontal: 14,
    },
    driftSuggestText: {
        color: '#fff',
        fontWeight: '600',
    },
    title: {
        fontSize: 24,
        fontWeight: 'bold',
        marginBottom: 8,
    },
    subtitle: {
        fontSize: 18,
        marginBottom: 16,
    },
    hangoutListContainer: {
        backgroundColor: '#f5f5f5',
        borderRadius: 12,
        padding: 8,
        marginTop: 8,
        marginBottom: 16,
        height: 300, // Fixed height for the container
    },
    hangoutList: {
        flex: 1,
    },
    deleteButton: {
        backgroundColor: '#ff4444',
        padding: 12,
        borderRadius: 8,
        alignItems: 'center',
        marginTop: 20,
    },
    deleteButtonText: {
        color: 'white',
        fontSize: 16,
        fontWeight: 'bold',
    },
    header: {
        flexDirection: 'row',
        alignItems: 'flex-start',
        padding: 16,
        minHeight: 60,
    },
    headerTextContainer: {
        flex: 1,
        marginLeft: 12,
    },
    headerIcon: {
        width: 40,
        height: 40,
        borderRadius: 20,
    },
    editButton: {
        position: 'absolute',
        right: 16,
        top: 52,
        paddingVertical: 4,
        paddingHorizontal: 12,
        backgroundColor: '#e8f0fe',
        borderRadius: 6,
        borderWidth: 1,
        borderColor: '#5c8ed6',
    },
    editButtonText: {
        fontSize: 12,
        color: '#5c8ed6',
        fontWeight: '500',
    },
    infoEditButton: {
        paddingVertical: 4,
        paddingHorizontal: 12,
        backgroundColor: '#e8f0fe',
        borderRadius: 6,
        borderWidth: 1,
        borderColor: '#5c8ed6',
    },
    iconSelector: {
        marginBottom: 20,
        padding: 16,
        backgroundColor: '#f5f5f5',
        borderRadius: 12,
    },
    editLabel: {
        fontSize: 16,
        fontWeight: '600',
        color: '#2c3e50',
        marginBottom: 8,
    },
    editInput: {
        backgroundColor: '#fff',
        borderWidth: 1,
        borderColor: '#ddd',
        borderRadius: 8,
        padding: 12,
        fontSize: 16,
        marginBottom: 16,
    },
    editActions: {
        flexDirection: 'row',
        justifyContent: 'flex-end',
        gap: 12,
        marginTop: 16,
    },
    cancelButton: {
        paddingVertical: 8,
        paddingHorizontal: 16,
    },
    cancelButtonText: {
        color: '#666',
        fontSize: 16,
    },
    saveButton: {
        backgroundColor: '#5c8ed6',
        paddingVertical: 8,
        paddingHorizontal: 16,
        borderRadius: 6,
    },
    saveButtonText: {
        color: '#fff',
        fontSize: 16,
        fontWeight: '500',
    },
    section: {
        marginVertical: 24,
    },
    sectionHeader: {
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'space-between',
        marginBottom: 12,
    },
    sectionTitle: {
        fontSize: 20,
        fontWeight: 'bold',
        color: '#2c3e50',
    },
    userList: {
        backgroundColor: '#fff',
        borderRadius: 12,
        padding: 12,
    },
    userSection: {
        marginBottom: 16,
    },
    userSectionTitle: {
        fontSize: 16,
        fontWeight: '600',
        color: '#666',
        marginBottom: 4,
    },
    userItem: {
        flexDirection: 'row',
        alignItems: 'center',
        paddingVertical: 8,
        paddingHorizontal: 8,
    },
    userName: {
        fontSize: 16,
        color: '#2c3e50',
        flex: 1,
        marginRight: 8,
    },
    actionButtons: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 8,
    },
    adminToggle: {
        backgroundColor: '#f0f0f0',
        paddingVertical: 4,
        paddingHorizontal: 8,
        borderRadius: 4,
        alignItems: 'center',
    },
    adminToggleText: {
        color: '#666',
        fontSize: 12,
    },
    removeButton: {
        padding: 4,
    },
    addButton: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 8,
        paddingVertical: 8,
        paddingHorizontal: 12,
        backgroundColor: '#f0f0f0',
        borderRadius: 8,
    },
    addButtonText: {
        color: '#5c8ed6',
        fontSize: 14,
        fontWeight: '500',
    },
    modalOverlay: {
        flex: 1,
        backgroundColor: 'rgba(0, 0, 0, 0.5)',
        justifyContent: 'center',
        alignItems: 'center',
    },
    modalContent: {
        backgroundColor: 'white',
        borderRadius: 12,
        padding: 20,
        width: '80%',
        gap: 16,
    },
    modalHeader: {
        flexDirection: 'row',
        justifyContent: 'space-between',
        alignItems: 'center',
        marginBottom: 4,
    },
    modalTitle: {
        fontSize: 20,
        fontWeight: 'bold',
        color: '#2c3e50',
    },
    input: {
        borderWidth: 1,
        borderColor: '#ddd',
        borderRadius: 8,
        padding: 12,
        fontSize: 16,
    },
    modalButtons: {
        flexDirection: 'row',
        justifyContent: 'flex-end',
        gap: 12,
    },
    modalButton: {
        paddingVertical: 8,
        paddingHorizontal: 16,
        borderRadius: 6,
        minWidth: 80,
        alignItems: 'center',
    },
    addMemberButton: {
        backgroundColor: '#5c8ed6',
    },
    buttonText: {
        color: 'white',
        fontSize: 16,
        fontWeight: '500',
    },
    createEventButton: {
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'center',
        backgroundColor: '#5c8ed6',
        borderRadius: 12,
        margin: 16,
        padding: 16,
        gap: 8,
        shadowColor: '#000',
        shadowOffset: {
            width: 0,
            height: 2,
        },
        shadowOpacity: 0.1,
        shadowRadius: 4,
        elevation: 3,
    },
    createEventText: {
        color: '#fff',
        fontSize: 18,
        fontWeight: '600',
    },
    memberList: {
        maxHeight: 200, // Fixed height for each member list
    },
    infoSection: {
        backgroundColor: '#f5f5f5',
        borderRadius: 12,
        padding: 16,
        marginBottom: 16,
    },
    infoText: {
        fontSize: 16,
        color: '#2c3e50',
        lineHeight: 24,
    },
    infoInput: {
        height: 100,
        textAlignVertical: 'top',
    },
    linkText: {
        color: '#5c8ed6',
        textDecorationLine: 'underline',
    },
    leaveButton: {
        backgroundColor: '#ff8888',
        padding: 12,
        borderRadius: 8,
        alignItems: 'center',
        marginTop: 20,
    },
    leaveButtonText: {
        color: 'white',
        fontSize: 16,
        fontWeight: 'bold',
    },
});