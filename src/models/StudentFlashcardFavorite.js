const { isPreviewUserId } = require('../services/previewSession');

const FAVORITES_COLLECTION = 'studentFlashcardFavorites';

/**
 * Starred ("favorite") cards in student-created flashcard sets (#784).
 *
 * A star is the viewer's own bookmark: it never changes the card, and the
 * card's author can't see who starred it. So, like StudentFlashcardMastery,
 * it lives in its own per-viewer collection instead of on the set document,
 * where a `favoritedBy` array would leak other students' ids to the author.
 *
 * Document shape:
 * {
 *   studentId, setId, courseId,
 *   cardIds: [cardId, ...],
 *   updatedAt, createdAt
 * }
 */

function getFavoritesCollection(db) {
    return db.collection(FAVORITES_COLLECTION);
}

async function ensureIndexes(db) {
    await getFavoritesCollection(db).createIndex({ studentId: 1, setId: 1 }, { unique: true });
}

/** The card ids this student has starred in this set (empty if none). */
async function getFavoriteCardIds(db, studentId, setId) {
    const doc = await getFavoritesCollection(db).findOne({ studentId, setId });
    return (doc && Array.isArray(doc.cardIds)) ? doc.cardIds : [];
}

/**
 * Star or unstar one card. Skipped for a "View as Student" sandbox session,
 * same as StudentFlashcardMastery.markCard: the preview identity is torn
 * down on exit, so anything written for it would be lost anyway.
 */
async function setFavorite(db, { studentId, setId, courseId, cardId, favorited }) {
    if (isPreviewUserId(studentId)) {
        return { skipped: true, reason: 'preview' };
    }

    const now = new Date();
    const update = favorited
        ? { $addToSet: { cardIds: cardId }, $set: { courseId, updatedAt: now }, $setOnInsert: { createdAt: now } }
        : { $pull: { cardIds: cardId }, $set: { courseId, updatedAt: now }, $setOnInsert: { createdAt: now } };

    return getFavoritesCollection(db).findOneAndUpdate(
        { studentId, setId },
        update,
        { upsert: true, returnDocument: 'after' }
    );
}

/** Drop a deleted card from every student's stars. */
async function removeCardFromFavorites(db, setId, cardId) {
    await getFavoritesCollection(db).updateMany(
        { setId },
        { $pull: { cardIds: cardId }, $set: { updatedAt: new Date() } }
    );
}

/** Deleted alongside the set itself. */
async function deleteFavoritesForSet(db, setId) {
    await getFavoritesCollection(db).deleteMany({ setId });
}

module.exports = {
    ensureIndexes,
    getFavoriteCardIds,
    setFavorite,
    removeCardFromFavorites,
    deleteFavoritesForSet
};
