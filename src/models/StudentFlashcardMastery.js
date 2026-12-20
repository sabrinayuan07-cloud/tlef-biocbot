const { isPreviewUserId } = require('../services/previewSession');

const MASTERY_COLLECTION = 'studentFlashcardMastery';

/**
 * Quizlet-style "Still learning" / "Know it" tracking for student-created
 * flashcard sets (#785, built on #696). Kept in its own collection rather
 * than embedded on StudentFlashcardSet, because mastery is per-*viewer* -
 * any enrolled student practicing a shared Class Set needs their own
 * progress against cards they don't own, so it can't live alongside the
 * set's author-owned fields. Mirrors FlashcardDeck's flashcardProgress
 * collection (same studentId+setId-keyed shape, same 'known'/'learning'
 * mastery values), which does the same job for instructor decks.
 *
 * Document shape:
 * {
 *   studentId, setId, courseId,
 *   cardMastery: { [cardId]: 'known' | 'learning' },
 *   updatedAt, createdAt
 * }
 */

function getMasteryCollection(db) {
    return db.collection(MASTERY_COLLECTION);
}

async function ensureIndexes(db) {
    const mastery = getMasteryCollection(db);
    await mastery.createIndex({ studentId: 1, setId: 1 }, { unique: true });
}

async function getMastery(db, studentId, setId) {
    return getMasteryCollection(db).findOne({ studentId, setId });
}

/**
 * Mark one card and persist it. Skipped for a "View as Student" sandbox
 * session, same reasoning as FlashcardDeck.saveStudentReview - a preview
 * identity is torn down on exit, so writing real progress for it would be
 * silently lost data for no benefit.
 */
async function markCard(db, { studentId, setId, courseId, cardId, rating }) {
    if (isPreviewUserId(studentId)) {
        return { skipped: true, reason: 'preview' };
    }

    const mastery = rating === 'known' ? 'known' : 'learning';
    const now = new Date();
    const result = await getMasteryCollection(db).findOneAndUpdate(
        { studentId, setId },
        {
            $set: {
                courseId,
                [`cardMastery.${cardId}`]: mastery,
                updatedAt: now
            },
            $setOnInsert: { createdAt: now }
        },
        { upsert: true, returnDocument: 'after' }
    );
    return result;
}

/** Deleted alongside the set itself, so a removed set doesn't leave orphaned
 * per-student progress rows behind. */
async function deleteMasteryForSet(db, setId) {
    await getMasteryCollection(db).deleteMany({ setId });
}

/**
 * Forget every student's mark on one card (#785). Called when the author
 * changes the card's text - a "Know it" earned against the old wording no
 * longer says anything about the new one - and when the card is deleted, so
 * a removed card doesn't linger in anyone's progress.
 */
async function clearCardMastery(db, setId, cardId) {
    await getMasteryCollection(db).updateMany(
        { setId },
        { $unset: { [`cardMastery.${cardId}`]: '' }, $set: { updatedAt: new Date() } }
    );
}

module.exports = {
    ensureIndexes,
    getMastery,
    markCard,
    clearCardMastery,
    deleteMasteryForSet
};
