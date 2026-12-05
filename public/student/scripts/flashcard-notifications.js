/**
 * Flashcard Notification System for Students (#696)
 * Polls for activity on the student's own flashcard sets - an instructor
 * flag landing/resolving, or a classmate's peer report - and surfaces a
 * toast. Mirrors flag-notifications.js's mechanics (same poll/visibility
 * pattern, same DOM-building helpers reused directly), rewritten for card
 * events rather than FlaggedQuestion-shaped data.
 */

const flashcardNotificationState = {
    lastKnownCardEvents: {}, // cardId -> { flagStatus, openReportCount }
    pollingInterval: null,
    isPolling: false,
    isChecking: false,
    pollIntervalMs: 30000,
    storageKey: 'biocbot_last_known_card_events'
};

async function initializeFlashcardNotifications() {
    await waitForAuthReady();
    loadLastKnownCardEvents();
    startFlashcardPolling();

    setTimeout(() => {
        checkForCardUpdates();
    }, 2000);

    document.addEventListener('visibilitychange', () => {
        if (!document.hidden) {
            setTimeout(() => {
                checkForCardUpdates();
            }, 500);
        }
    });
}

function loadLastKnownCardEvents() {
    try {
        const stored = localStorage.getItem(flashcardNotificationState.storageKey);
        flashcardNotificationState.lastKnownCardEvents = stored ? JSON.parse(stored) : {};
    } catch (error) {
        flashcardNotificationState.lastKnownCardEvents = {};
    }
}

function saveLastKnownCardEvents(events) {
    try {
        localStorage.setItem(flashcardNotificationState.storageKey, JSON.stringify(events));
    } catch (error) {
        // Storage full/unavailable - notifications just won't persist across reloads.
    }
    flashcardNotificationState.lastKnownCardEvents = events;
}

function startFlashcardPolling() {
    if (flashcardNotificationState.isPolling) return;
    if (flashcardNotificationState.pollingInterval) {
        clearInterval(flashcardNotificationState.pollingInterval);
    }
    flashcardNotificationState.isPolling = true;
    flashcardNotificationState.pollingInterval = setInterval(() => {
        checkForCardUpdates();
    }, flashcardNotificationState.pollIntervalMs);

    document.addEventListener('visibilitychange', () => {
        if (document.hidden) {
            if (flashcardNotificationState.pollingInterval) {
                clearInterval(flashcardNotificationState.pollingInterval);
                flashcardNotificationState.pollingInterval = null;
            }
        } else if (!flashcardNotificationState.pollingInterval) {
            flashcardNotificationState.pollingInterval = setInterval(() => {
                checkForCardUpdates();
            }, flashcardNotificationState.pollIntervalMs);
        }
    });
}

async function checkForCardUpdates() {
    if (flashcardNotificationState.isChecking) return;
    flashcardNotificationState.isChecking = true;

    try {
        const courseId = localStorage.getItem('selectedCourseId');
        if (!courseId) return;

        const response = await fetch(`/api/student-flashcard-sets/student/notifications/mine?courseId=${encodeURIComponent(courseId)}`, { credentials: 'include' });
        if (!response.ok) throw new Error(`HTTP error! status: ${response.status}`);

        const result = await response.json();
        if (!result.success) throw new Error(result.message || 'Failed to fetch flashcard activity');

        const activity = result.data || [];
        const lastKnown = flashcardNotificationState.lastKnownCardEvents;
        const hadPriorData = Object.keys(lastKnown).length > 0;

        if (hadPriorData) {
            detectCardEventChanges(lastKnown, activity);
        }

        const nextKnown = {};
        activity.forEach((item) => {
            nextKnown[item.cardId] = {
                flagStatus: item.flag ? item.flag.status : null,
                openReportCount: item.openReportCount || 0
            };
        });
        saveLastKnownCardEvents(nextKnown);
    } catch (error) {
        // Transient network/API errors just mean a missed poll - the next
        // interval retries.
    } finally {
        flashcardNotificationState.isChecking = false;
    }
}

function detectCardEventChanges(lastKnown, currentActivity) {
    currentActivity.forEach((item) => {
        const previous = lastKnown[item.cardId];
        const currentFlagStatus = item.flag ? item.flag.status : null;

        if (!previous) {
            // A card that's newly flagged (not just newly fetched - the
            // caller only diffs once prior data exists) is worth a toast.
            if (currentFlagStatus === 'pending') {
                showCardFlaggedNotification(item);
            }
            return;
        }

        if (previous.flagStatus !== 'pending' && currentFlagStatus === 'pending') {
            showCardFlaggedNotification(item);
        } else if (previous.flagStatus === 'pending' && currentFlagStatus === 'resolved') {
            showCardApprovedNotification(item);
        } else if (previous.flagStatus === 'resubmitted' && currentFlagStatus === 'resolved') {
            showCardApprovedNotification(item);
        }

        if ((item.openReportCount || 0) > (previous.openReportCount || 0)) {
            showCardReportedNotification(item);
        }
    });
}

function truncateFront(front) {
    const text = front || 'your card';
    return text.length > 50 ? `${text.substring(0, 50)}...` : text;
}

function goToSetInMySets(setId) {
    window.location.href = `/student/flashcards?tab=mine&setId=${encodeURIComponent(setId)}`;
}

function showCardFlaggedNotification(item) {
    const notification = createNotificationElement(
        `Your instructor flagged "${truncateFront(item.front)}". Click to fix it.`,
        'info',
        () => goToSetInMySets(item.setId)
    );
    showFlagNotificationElement(notification);
}

function showCardApprovedNotification(item) {
    const notification = createNotificationElement(
        `Your card "${truncateFront(item.front)}" was approved and is visible again.`,
        'success',
        () => goToSetInMySets(item.setId)
    );
    showFlagNotificationElement(notification);
}

function showCardReportedNotification(item) {
    const notification = createNotificationElement(
        `A classmate reported "${truncateFront(item.front)}". Click to review it.`,
        'info',
        () => goToSetInMySets(item.setId)
    );
    showFlagNotificationElement(notification);
}
