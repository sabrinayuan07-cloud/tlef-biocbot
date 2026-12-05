const { createId } = require('../services/id');

const SETS_COLLECTION = 'studentFlashcardSets';

/**
 * Student-created, peer-shared flashcard sets (issue #696). A separate
 * system from FlashcardDeck (instructor-authored decks): a set can span
 * multiple units (e.g. a "Midterm 1" set covering units 1-5) and many
 * students can create sets touching the same unit, so this deliberately
 * does not reuse FlashcardDeck's unique (courseId, lectureName) index.
 *
 * Set schema:
 * {
 *   setId, courseId,
 *   authorId, authorName,       // real identity, always stored; stripped
 *                                // only at the route layer for peer viewers
 *   title,
 *   description,                // optional short set-level blurb, shown under the title
 *   unitNames: [String],        // one or more course.lectures[].name values
 *   isAnonymous: Boolean,       // hide author from other students (not staff)
 *   isPrivate: Boolean,         // true = only the author can see this set at all
 *                                // (classmates never see it; staff still can, for moderation)
 *   cards: [{
 *     cardId, front, back,
 *     visible: Boolean,         // false while an instructor flag is active
 *     hiddenByAuthor: Boolean,  // independent manual toggle, author's choice
 *     flag: null | {
 *       flagId, status,          // 'pending' | 'resubmitted' | 'resolved'
 *       reason, note,
 *       flaggedBy, flaggedByName, flaggedAt,
 *       resubmittedAt, resolvedAt, resolvedBy
 *     },
 *     reports: [{                // peer reports, independent of visible/flag
 *       reportId, reason, comment,
 *       reporterId, reporterName, // shown to instructor only, never author
 *       status,                   // 'open' | 'dismissed' | 'resolved'
 *       createdAt, resolvedAt,
 *       resolution                // 'edited' | 'dismissed' | 'hidden' | 'deleted'
 *     }],
 *     createdAt, updatedAt
 *   }],
 *   createdAt, updatedAt
 * }
 */

// Matches the real 5-tag taxonomy already used for message flagging
// (public/student/scripts/student-chat-core.js), reused here for both peer
// card reports and instructor card flags so there's one enum, not two.
const REPORT_REASONS = Object.freeze(['incorrect', 'inappropriate', 'unclear', 'confusing', 'typo']);

function isValidReportReason(reason) {
    return REPORT_REASONS.includes(reason);
}

function getSetsCollection(db) {
    return db.collection(SETS_COLLECTION);
}

function normalizeText(value, maxLength) {
    return String(value || '').replace(/\s+/g, ' ').trim().slice(0, maxLength);
}

function prepareCards(cards) {
    if (!Array.isArray(cards) || cards.length === 0) {
        throw new Error('A set needs at least one card');
    }
    const now = new Date();
    return cards.map((card) => {
        const front = normalizeText(card && card.front, 300);
        const back = normalizeText(card && card.back, 1200);
        if (!front || !back) {
            throw new Error('Every flashcard needs a front and back');
        }
        return {
            cardId: createId('sfc'),
            front,
            back,
            visible: true,
            hiddenByAuthor: false,
            flag: null,
            reports: [],
            createdAt: now,
            updatedAt: now
        };
    });
}

async function ensureIndexes(db) {
    const sets = getSetsCollection(db);
    await sets.createIndex({ setId: 1 }, { unique: true });
    await sets.createIndex({ courseId: 1 });
    await sets.createIndex({ courseId: 1, authorId: 1 });
    // Multikey, NOT unique - several sets (even from different authors) can
    // legitimately cover the same unit, unlike FlashcardDeck's one-per-unit rule.
    await sets.createIndex({ courseId: 1, unitNames: 1 });
}

async function createSet(db, { courseId, authorId, authorName, title, description, unitNames, isAnonymous, isPrivate, cards }) {
    if (!Array.isArray(unitNames) || unitNames.length === 0) {
        throw new Error('A set must cover at least one unit');
    }
    const now = new Date();
    const doc = {
        setId: createId('sfs'),
        courseId,
        authorId,
        authorName: normalizeText(authorName, 160),
        title: normalizeText(title, 160) || 'Untitled set',
        description: normalizeText(description, 300),
        unitNames: [...new Set(unitNames.map(name => normalizeText(name, 120)).filter(Boolean))],
        isAnonymous: isAnonymous === true,
        isPrivate: isPrivate === true,
        cards: prepareCards(cards),
        createdAt: now,
        updatedAt: now
    };
    await getSetsCollection(db).insertOne(doc);
    return doc;
}

async function getSetById(db, setId) {
    return getSetsCollection(db).findOne({ setId });
}

async function listSetsForCourse(db, courseId) {
    return getSetsCollection(db).find({ courseId }).sort({ createdAt: -1 }).toArray();
}

async function listOtherStudentsSetsForCourse(db, courseId, excludeAuthorId) {
    return getSetsCollection(db)
        .find({ courseId, authorId: { $ne: excludeAuthorId }, isPrivate: { $ne: true } })
        .sort({ createdAt: -1 })
        .toArray();
}

async function listOwnSets(db, courseId, authorId) {
    return getSetsCollection(db).find({ courseId, authorId }).sort({ createdAt: -1 }).toArray();
}

async function updateSetMeta(db, setId, authorId, { title, description, unitNames, isAnonymous, isPrivate }) {
    const existing = await getSetById(db, setId);
    if (!existing) return null;
    if (existing.authorId !== authorId) throw new Error('Only the author can edit this set');

    const set = { updatedAt: new Date() };
    if (title !== undefined) set.title = normalizeText(title, 160) || existing.title;
    if (description !== undefined) set.description = normalizeText(description, 300);
    if (unitNames !== undefined) {
        if (!Array.isArray(unitNames) || unitNames.length === 0) {
            throw new Error('A set must cover at least one unit');
        }
        set.unitNames = [...new Set(unitNames.map(name => normalizeText(name, 120)).filter(Boolean))];
    }
    if (isAnonymous !== undefined) set.isAnonymous = isAnonymous === true;
    if (isPrivate !== undefined) set.isPrivate = isPrivate === true;

    await getSetsCollection(db).updateOne({ setId }, { $set: set });
    return getSetById(db, setId);
}

async function deleteSet(db, setId, authorId) {
    const existing = await getSetById(db, setId);
    if (!existing) return false;
    if (existing.authorId !== authorId) throw new Error('Only the author can delete this set');
    const result = await getSetsCollection(db).deleteOne({ setId });
    return result.deletedCount > 0;
}

/**
 * Fetch a set and run a mutation over its cards array, then persist the
 * whole array back - same fetch/mutate/replace-array approach
 * FlashcardDeck.updateCardText uses, since a single card lives inside an
 * array field with no positional-update helper to build on.
 * @param {Object} db - MongoDB database instance
 * @param {string} setId - Set containing the card
 * @param {string} cardId - Card to find
 * @param {(card: Object, cards: Object[]) => Object} mutate - Returns the replacement card
 * @returns {Promise<Object|null>} The updated set, or null if the set/card doesn't exist
 */
async function mutateCard(db, setId, cardId, mutate) {
    const existing = await getSetById(db, setId);
    if (!existing) return null;
    const cards = existing.cards || [];
    const index = cards.findIndex(card => card.cardId === cardId);
    if (index === -1) throw new Error('Flashcard not found');

    const updated = [...cards];
    updated[index] = { ...mutate(cards[index], cards), updatedAt: new Date() };

    await getSetsCollection(db).updateOne({ setId }, { $set: { cards: updated, updatedAt: new Date() } });
    return getSetById(db, setId);
}

function assertOwnerOrThrow(set, authorId) {
    if (set.authorId !== authorId) throw new Error('Only the author can do this');
}

async function addCard(db, setId, authorId, { front, back }) {
    const existing = await getSetById(db, setId);
    if (!existing) return null;
    assertOwnerOrThrow(existing, authorId);

    const [newCard] = prepareCards([{ front, back }]);
    const cards = [...(existing.cards || []), newCard];
    await getSetsCollection(db).updateOne({ setId }, { $set: { cards, updatedAt: new Date() } });
    return getSetById(db, setId);
}

/**
 * Edit a card's text (author only). Auto-resolves open peer reports
 * (resolution: 'edited') and, if an instructor flag is awaiting a fix,
 * moves it from 'pending' to 'resubmitted' so the instructor's queue
 * shows it needs re-review - the card stays hidden from classmates either
 * way until the instructor approves it.
 */
async function updateCard(db, setId, authorId, cardId, { front, back }) {
    const existing = await getSetById(db, setId);
    if (!existing) return null;
    assertOwnerOrThrow(existing, authorId);

    const front2 = normalizeText(front, 300);
    const back2 = normalizeText(back, 1200);
    if (!front2 || !back2) {
        throw new Error('Every flashcard needs a front and back');
    }

    return mutateCard(db, setId, cardId, (card) => {
        const now = new Date();
        const reports = (card.reports || []).map(report => (
            report.status === 'open'
                ? { ...report, status: 'resolved', resolvedAt: now, resolution: 'edited' }
                : report
        ));
        const flag = card.flag && card.flag.status === 'pending'
            ? { ...card.flag, status: 'resubmitted', resubmittedAt: now }
            : card.flag;
        return { ...card, front: front2, back: back2, reports, flag };
    });
}

async function toggleCardHidden(db, setId, authorId, cardId, hiddenByAuthor) {
    const existing = await getSetById(db, setId);
    if (!existing) return null;
    assertOwnerOrThrow(existing, authorId);
    return mutateCard(db, setId, cardId, (card) => ({ ...card, hiddenByAuthor: hiddenByAuthor === true }));
}

/** Re-order the cards array to match the author's drag-and-drop. */
async function reorderCards(db, setId, authorId, cardIds) {
    const existing = await getSetById(db, setId);
    if (!existing) return null;
    assertOwnerOrThrow(existing, authorId);

    const cards = existing.cards || [];
    if (!Array.isArray(cardIds) || cardIds.length !== cards.length) {
        throw new Error('The new card order must include every card exactly once');
    }
    // A duplicate id in cardIds would otherwise pass silently: the array
    // length already matches cards.length (checked above), so a duplicate
    // always means some other card's id is missing - that card would
    // vanish from the set while the duplicate id's card is kept twice.
    if (new Set(cardIds).size !== cards.length) {
        throw new Error('The new card order must include every card exactly once');
    }
    const byId = new Map(cards.map(card => [card.cardId, card]));
    const reordered = cardIds.map((cardId) => {
        const card = byId.get(cardId);
        if (!card) throw new Error('The new card order must include every card exactly once');
        return card;
    });

    await getSetsCollection(db).updateOne({ setId }, { $set: { cards: reordered, updatedAt: new Date() } });
    return getSetById(db, setId);
}

async function deleteCard(db, setId, authorId, cardId) {
    const existing = await getSetById(db, setId);
    if (!existing) return null;
    assertOwnerOrThrow(existing, authorId);

    const cards = (existing.cards || []).filter(card => card.cardId !== cardId);
    if (cards.length === existing.cards.length) throw new Error('Flashcard not found');
    await getSetsCollection(db).updateOne({ setId }, { $set: { cards, updatedAt: new Date() } });
    return getSetById(db, setId);
}

async function instructorFlagCard(db, setId, cardId, { reason, note, flaggedBy, flaggedByName }) {
    if (!isValidReportReason(reason)) throw new Error('Invalid flag reason');
    return mutateCard(db, setId, cardId, (card) => ({
        ...card,
        visible: false,
        flag: {
            flagId: createId('sfflag'),
            status: 'pending',
            reason,
            note: normalizeText(note, 1000),
            flaggedBy,
            flaggedByName,
            flaggedAt: new Date(),
            resubmittedAt: null,
            resolvedAt: null,
            resolvedBy: null
        }
    }));
}

async function instructorReapproveCard(db, setId, cardId, resolvedBy) {
    return mutateCard(db, setId, cardId, (card) => {
        if (!card.flag || card.flag.status !== 'resubmitted') {
            throw new Error('Only a resubmitted card can be re-approved');
        }
        return {
            ...card,
            visible: true,
            flag: { ...card.flag, status: 'resolved', resolvedAt: new Date(), resolvedBy }
        };
    });
}

async function instructorReflagCard(db, setId, cardId, { reason, note, flaggedBy, flaggedByName }) {
    if (!isValidReportReason(reason)) throw new Error('Invalid flag reason');
    return mutateCard(db, setId, cardId, (card) => {
        if (!card.flag || card.flag.status !== 'resubmitted') {
            throw new Error('Only a resubmitted card can be re-flagged');
        }
        return {
            ...card,
            visible: false,
            flag: {
                ...card.flag,
                status: 'pending',
                reason,
                note: normalizeText(note, 1000),
                flaggedBy,
                flaggedByName,
                flaggedAt: new Date()
            }
        };
    });
}

async function addPeerReport(db, setId, cardId, { reason, comment, reporterId, reporterName }) {
    if (!isValidReportReason(reason)) throw new Error('Invalid report reason');
    const existing = await getSetById(db, setId);
    if (!existing) return null;
    if (existing.authorId === reporterId) throw new Error('You cannot report your own card');

    return mutateCard(db, setId, cardId, (card) => ({
        ...card,
        reports: [
            ...(card.reports || []),
            {
                reportId: createId('sfreport'),
                reason,
                comment: normalizeText(comment, 1000),
                reporterId,
                reporterName,
                status: 'open',
                createdAt: new Date(),
                resolvedAt: null,
                resolution: null
            }
        ]
    }));
}

async function dismissPeerReport(db, setId, authorId, cardId, reportId) {
    const existing = await getSetById(db, setId);
    if (!existing) return null;
    assertOwnerOrThrow(existing, authorId);

    return mutateCard(db, setId, cardId, (card) => {
        const reports = (card.reports || []).map(report => (
            report.reportId === reportId && report.status === 'open'
                ? { ...report, status: 'dismissed', resolvedAt: new Date(), resolution: 'dismissed' }
                : report
        ));
        return { ...card, reports };
    });
}

/**
 * Own cards with something to notify about - an active instructor flag
 * (any status) or at least one open peer report. Powers the student
 * notification poller.
 */
async function getCardsAuthoredWithActivity(db, courseId, authorId) {
    const sets = await listOwnSets(db, courseId, authorId);
    const activity = [];
    for (const set of sets) {
        for (const card of set.cards || []) {
            const hasOpenReport = (card.reports || []).some(report => report.status === 'open');
            if (card.flag || hasOpenReport) {
                activity.push({
                    setId: set.setId,
                    setTitle: set.title,
                    cardId: card.cardId,
                    front: card.front,
                    flag: card.flag,
                    openReportCount: (card.reports || []).filter(report => report.status === 'open').length
                });
            }
        }
    }
    return activity;
}

module.exports = {
    SETS_COLLECTION,
    REPORT_REASONS,
    isValidReportReason,
    ensureIndexes,
    prepareCards,
    createSet,
    getSetById,
    listSetsForCourse,
    listOtherStudentsSetsForCourse,
    listOwnSets,
    updateSetMeta,
    deleteSet,
    addCard,
    updateCard,
    toggleCardHidden,
    reorderCards,
    deleteCard,
    instructorFlagCard,
    instructorReapproveCard,
    instructorReflagCard,
    addPeerReport,
    dismissPeerReport,
    getCardsAuthoredWithActivity
};
