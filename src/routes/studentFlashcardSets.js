/**
 * Student-created, peer-shared flashcard sets (issue #696).
 * A separate system from src/routes/flashcards.js (instructor-authored
 * decks) - that file and its routes are untouched by this feature.
 */

const express = require('express');
const router = express.Router();
const CourseModel = require('../models/Course');
const StudentFlashcardSet = require('../models/StudentFlashcardSet');
const StudentFlashcardMastery = require('../models/StudentFlashcardMastery');
const StudentFlashcardFavorite = require('../models/StudentFlashcardFavorite');
const { hasPermission } = require('../services/permissions');

router.use(express.json());

async function requireStudentCourse(db, req, res, courseId) {
    if (!req.user) {
        res.status(401).json({ success: false, message: 'Authentication required' });
        return null;
    }
    if (req.user.role !== 'student') {
        res.status(403).json({ success: false, message: 'This endpoint is only available to students' });
        return null;
    }
    const course = await CourseModel.getCourseById(db, courseId);
    if (!course) {
        res.status(404).json({ success: false, message: 'Course not found' });
        return null;
    }
    const enrollment = await CourseModel.getStudentEnrollment(db, courseId, req.user.userId);
    if (!enrollment.success || enrollment.enrolled === false) {
        res.status(403).json({ success: false, message: 'You are not enrolled in this course' });
        return null;
    }
    return course;
}

/**
 * Instructor-or-permitted-TA gate for the moderation endpoints, mirroring
 * mentalHealthFlags.js's requireCourseStaff (mid-handler hasPermission call,
 * not the page-level authMiddleware.requirePermission - that one only
 * checks TAs and assumes an instructor already passed a page-level gate;
 * here we need the full admin/instructor-course-access/TA-permission check).
 */
async function requireFlashcardSetStaff(db, req, res, courseId) {
    if (!req.user) {
        res.status(401).json({ success: false, message: 'Authentication required' });
        return false;
    }
    if (await hasPermission(db, req.user, courseId, 'flashcardSets')) return true;
    res.status(403).json({ success: false, message: 'Access denied' });
    return false;
}

function assertSetBelongsToCourse(set, courseId) {
    if (!set || set.courseId !== courseId) {
        throw Object.assign(new Error('Flashcard set not found'), { status: 404 });
    }
}

/** A private set never reaches instructor/TA moderation - same 404 as a
 * missing set, so a direct setId guess can't distinguish "private" from
 * "doesn't exist". */
function assertSetVisibleToStaff(set) {
    if (set.isPrivate === true) {
        throw Object.assign(new Error('Flashcard set not found'), { status: 404 });
    }
}

// ---------- Student-facing serializers ----------

/**
 * A set as seen by a student browsing someone ELSE's set: author identity
 * stripped when isAnonymous, and only cards currently shown to classmates
 * (visible !== false && !hiddenByAuthor) - a peer never sees an
 * instructor-flagged or author-hidden card, nor sibling peer reports
 * (that identity is instructor-only, see serializeForInstructor).
 */
function serializeForPeerViewer(set) {
    const cards = (set.cards || [])
        .filter(card => card.visible !== false && !card.hiddenByAuthor)
        .map(card => ({ cardId: card.cardId, front: card.front, back: card.back }));
    return {
        setId: set.setId,
        title: set.title,
        description: set.description || '',
        unitNames: set.unitNames,
        authorName: set.isAnonymous ? 'Anonymous' : set.authorName,
        cardCount: cards.length,
        cards,
        createdAt: set.createdAt
    };
}

/** A set as seen by its own author: every card, with full flag/report state. */
function serializeForAuthor(set) {
    return {
        setId: set.setId,
        title: set.title,
        description: set.description || '',
        unitNames: set.unitNames,
        isAnonymous: set.isAnonymous,
        isPrivate: set.isPrivate === true,
        createdAt: set.createdAt,
        updatedAt: set.updatedAt,
        cards: (set.cards || []).map(card => ({
            cardId: card.cardId,
            front: card.front,
            back: card.back,
            visible: card.visible !== false,
            hiddenByAuthor: card.hiddenByAuthor === true,
            flag: card.flag,
            // Reporter identity is never sent to the author, only to staff.
            reports: (card.reports || []).map(({ reporterId, reporterName, ...rest }) => rest)
        }))
    };
}

/**
 * A set as seen by an instructor/permitted TA: real identity, reporter
 * names included, and every card the author is actually sharing. A card
 * the author hid themselves (hiddenByAuthor) is excluded - that's the
 * author's own call and isn't a moderation concern - but an
 * instructor-flagged card (visible:false via flag.status) stays, since
 * that's precisely the queue the instructor needs to track and re-approve.
 * Private sets never reach this serializer at all (filtered by callers).
 */
function serializeForInstructor(set) {
    return {
        setId: set.setId,
        title: set.title,
        description: set.description || '',
        unitNames: set.unitNames,
        authorId: set.authorId,
        authorName: set.authorName,
        isAnonymous: set.isAnonymous,
        isPrivate: set.isPrivate === true,
        createdAt: set.createdAt,
        updatedAt: set.updatedAt,
        cards: (set.cards || [])
            .filter(card => !card.hiddenByAuthor)
            .map(card => ({
                cardId: card.cardId,
                front: card.front,
                back: card.back,
                visible: card.visible !== false,
                flag: card.flag,
                reports: card.reports || [],
                openReportCount: (card.reports || []).filter(report => report.status === 'open').length
            }))
    };
}

function summarize(set, viewerId) {
    const isOwn = set.authorId === viewerId;
    return {
        setId: set.setId,
        title: set.title,
        description: set.description || '',
        unitNames: set.unitNames,
        authorName: isOwn || !set.isAnonymous ? set.authorName : 'Anonymous',
        isOwn,
        cardCount: (set.cards || []).filter(card => isOwn || (card.visible !== false && !card.hiddenByAuthor)).length,
        createdAt: set.createdAt
    };
}

// ================= Student endpoints =================

router.get('/student', async (req, res) => {
    try {
        const { courseId } = req.query;
        if (!courseId) return res.status(400).json({ success: false, message: 'courseId is required' });
        const db = req.app.locals.db;
        const course = await requireStudentCourse(db, req, res, courseId);
        if (!course) return;

        const sets = await StudentFlashcardSet.listSetsForCourse(db, courseId);
        // Private sets are visible only to their own author - classmates never see them.
        const visible = sets.filter(set => set.authorId === req.user.userId || set.isPrivate !== true);
        return res.json({ success: true, data: visible.map(set => summarize(set, req.user.userId)) });
    } catch (error) {
        console.error('Error listing flashcard sets:', error);
        return res.status(500).json({ success: false, message: 'Unable to load flashcard sets' });
    }
});

router.get('/student/mine', async (req, res) => {
    try {
        const { courseId } = req.query;
        if (!courseId) return res.status(400).json({ success: false, message: 'courseId is required' });
        const db = req.app.locals.db;
        const course = await requireStudentCourse(db, req, res, courseId);
        if (!course) return;

        const sets = await StudentFlashcardSet.listOwnSets(db, courseId, req.user.userId);
        return res.json({ success: true, data: sets.map(serializeForAuthor) });
    } catch (error) {
        console.error('Error listing own flashcard sets:', error);
        return res.status(500).json({ success: false, message: 'Unable to load your flashcard sets' });
    }
});

router.get('/student/notifications/mine', async (req, res) => {
    try {
        const { courseId } = req.query;
        if (!courseId) return res.status(400).json({ success: false, message: 'courseId is required' });
        const db = req.app.locals.db;
        const course = await requireStudentCourse(db, req, res, courseId);
        if (!course) return;

        const activity = await StudentFlashcardSet.getCardsAuthoredWithActivity(db, courseId, req.user.userId);
        return res.json({ success: true, data: activity });
    } catch (error) {
        console.error('Error loading flashcard notifications:', error);
        return res.status(500).json({ success: false, message: 'Unable to load notifications' });
    }
});

router.get('/student/:setId', async (req, res) => {
    try {
        const { courseId } = req.query;
        if (!courseId) return res.status(400).json({ success: false, message: 'courseId is required' });
        const db = req.app.locals.db;
        const course = await requireStudentCourse(db, req, res, courseId);
        if (!course) return;

        const set = await StudentFlashcardSet.getSetById(db, req.params.setId);
        assertSetBelongsToCourse(set, courseId);
        const isOwn = set.authorId === req.user.userId;
        if (set.isPrivate === true && !isOwn) {
            return res.status(404).json({ success: false, message: 'Flashcard set not found' });
        }

        const data = isOwn ? serializeForAuthor(set) : serializeForPeerViewer(set);
        return res.json({ success: true, data });
    } catch (error) {
        if (error.status === 404) return res.status(404).json({ success: false, message: error.message });
        console.error('Error loading flashcard set:', error);
        return res.status(500).json({ success: false, message: 'Unable to load flashcard set' });
    }
});

router.post('/student', async (req, res) => {
    try {
        const { courseId, title, description, unitNames, isAnonymous, isPrivate, cards } = req.body;
        if (!courseId) return res.status(400).json({ success: false, message: 'courseId is required' });
        const db = req.app.locals.db;
        const course = await requireStudentCourse(db, req, res, courseId);
        if (!course) return;

        const set = await StudentFlashcardSet.createSet(db, {
            courseId,
            authorId: req.user.userId,
            authorName: req.user.displayName || req.user.username,
            title,
            description,
            unitNames,
            isAnonymous,
            isPrivate,
            cards
        });
        return res.json({ success: true, message: 'Flashcard set created', data: serializeForAuthor(set) });
    } catch (error) {
        console.error('Error creating flashcard set:', error);
        return res.status(400).json({ success: false, message: error.message || 'Unable to create flashcard set' });
    }
});

router.put('/student/:setId', async (req, res) => {
    try {
        const { courseId, title, description, unitNames, isAnonymous, isPrivate } = req.body;
        if (!courseId) return res.status(400).json({ success: false, message: 'courseId is required' });
        const db = req.app.locals.db;
        const course = await requireStudentCourse(db, req, res, courseId);
        if (!course) return;

        const existing = await StudentFlashcardSet.getSetById(db, req.params.setId);
        assertSetBelongsToCourse(existing, courseId);

        const updated = await StudentFlashcardSet.updateSetMeta(db, req.params.setId, req.user.userId, { title, description, unitNames, isAnonymous, isPrivate });
        return res.json({ success: true, message: 'Flashcard set updated', data: serializeForAuthor(updated) });
    } catch (error) {
        if (error.status === 404) return res.status(404).json({ success: false, message: error.message });
        console.error('Error updating flashcard set:', error);
        return res.status(400).json({ success: false, message: error.message || 'Unable to update flashcard set' });
    }
});

router.delete('/student/:setId', async (req, res) => {
    try {
        const { courseId } = req.query;
        if (!courseId) return res.status(400).json({ success: false, message: 'courseId is required' });
        const db = req.app.locals.db;
        const course = await requireStudentCourse(db, req, res, courseId);
        if (!course) return;

        const existing = await StudentFlashcardSet.getSetById(db, req.params.setId);
        assertSetBelongsToCourse(existing, courseId);

        await StudentFlashcardSet.deleteSet(db, req.params.setId, req.user.userId);
        await StudentFlashcardMastery.deleteMasteryForSet(db, req.params.setId);
        await StudentFlashcardFavorite.deleteFavoritesForSet(db, req.params.setId);
        return res.json({ success: true, message: 'Flashcard set deleted' });
    } catch (error) {
        if (error.status === 404) return res.status(404).json({ success: false, message: error.message });
        console.error('Error deleting flashcard set:', error);
        return res.status(400).json({ success: false, message: error.message || 'Unable to delete flashcard set' });
    }
});

router.post('/student/:setId/cards', async (req, res) => {
    try {
        const { courseId, front, back } = req.body;
        if (!courseId) return res.status(400).json({ success: false, message: 'courseId is required' });
        const db = req.app.locals.db;
        const course = await requireStudentCourse(db, req, res, courseId);
        if (!course) return;

        const existing = await StudentFlashcardSet.getSetById(db, req.params.setId);
        assertSetBelongsToCourse(existing, courseId);

        const updated = await StudentFlashcardSet.addCard(db, req.params.setId, req.user.userId, { front, back });
        return res.json({ success: true, message: 'Card added', data: serializeForAuthor(updated) });
    } catch (error) {
        if (error.status === 404) return res.status(404).json({ success: false, message: error.message });
        console.error('Error adding flashcard:', error);
        return res.status(400).json({ success: false, message: error.message || 'Unable to add card' });
    }
});

router.put('/student/:setId/cards/reorder', async (req, res) => {
    try {
        const { courseId, cardIds } = req.body;
        if (!courseId) return res.status(400).json({ success: false, message: 'courseId is required' });
        const db = req.app.locals.db;
        const course = await requireStudentCourse(db, req, res, courseId);
        if (!course) return;

        const existing = await StudentFlashcardSet.getSetById(db, req.params.setId);
        assertSetBelongsToCourse(existing, courseId);

        const updated = await StudentFlashcardSet.reorderCards(db, req.params.setId, req.user.userId, cardIds);
        return res.json({ success: true, message: 'Card order saved', data: serializeForAuthor(updated) });
    } catch (error) {
        if (error.status === 404) return res.status(404).json({ success: false, message: error.message });
        console.error('Error reordering flashcards:', error);
        return res.status(400).json({ success: false, message: error.message || 'Unable to save card order' });
    }
});

router.put('/student/:setId/cards/:cardId', async (req, res) => {
    try {
        const { courseId, front, back } = req.body;
        if (!courseId) return res.status(400).json({ success: false, message: 'courseId is required' });
        const db = req.app.locals.db;
        const course = await requireStudentCourse(db, req, res, courseId);
        if (!course) return;

        const existing = await StudentFlashcardSet.getSetById(db, req.params.setId);
        assertSetBelongsToCourse(existing, courseId);

        const before = (existing.cards || []).find(card => card.cardId === req.params.cardId);
        const updated = await StudentFlashcardSet.updateCard(db, req.params.setId, req.user.userId, req.params.cardId, { front, back });
        // Reset everyone's "Know it"/"Still learning" on this card only when
        // its text actually changed (#785) - not on a save with no edits.
        const after = updated && (updated.cards || []).find(card => card.cardId === req.params.cardId);
        if (before && after && (before.front !== after.front || before.back !== after.back)) {
            await StudentFlashcardMastery.clearCardMastery(db, req.params.setId, req.params.cardId);
        }
        return res.json({ success: true, message: 'Card updated', data: serializeForAuthor(updated) });
    } catch (error) {
        if (error.status === 404) return res.status(404).json({ success: false, message: error.message });
        console.error('Error updating flashcard:', error);
        const status = /not found/i.test(error.message) ? 404 : 400;
        return res.status(status).json({ success: false, message: error.message || 'Unable to update card' });
    }
});

router.delete('/student/:setId/cards/:cardId', async (req, res) => {
    try {
        const { courseId } = req.query;
        if (!courseId) return res.status(400).json({ success: false, message: 'courseId is required' });
        const db = req.app.locals.db;
        const course = await requireStudentCourse(db, req, res, courseId);
        if (!course) return;

        const existing = await StudentFlashcardSet.getSetById(db, req.params.setId);
        assertSetBelongsToCourse(existing, courseId);

        const updated = await StudentFlashcardSet.deleteCard(db, req.params.setId, req.user.userId, req.params.cardId);
        if (updated) {
            await StudentFlashcardMastery.clearCardMastery(db, req.params.setId, req.params.cardId);
            await StudentFlashcardFavorite.removeCardFromFavorites(db, req.params.setId, req.params.cardId);
        }
        return res.json({ success: true, message: 'Card deleted', data: serializeForAuthor(updated) });
    } catch (error) {
        if (error.status === 404) return res.status(404).json({ success: false, message: error.message });
        console.error('Error deleting flashcard:', error);
        const status = /not found/i.test(error.message) ? 404 : 400;
        return res.status(status).json({ success: false, message: error.message || 'Unable to delete card' });
    }
});

router.put('/student/:setId/cards/:cardId/hidden', async (req, res) => {
    try {
        const { courseId, hidden } = req.body;
        if (!courseId) return res.status(400).json({ success: false, message: 'courseId is required' });
        const db = req.app.locals.db;
        const course = await requireStudentCourse(db, req, res, courseId);
        if (!course) return;

        const existing = await StudentFlashcardSet.getSetById(db, req.params.setId);
        assertSetBelongsToCourse(existing, courseId);

        const updated = await StudentFlashcardSet.toggleCardHidden(db, req.params.setId, req.user.userId, req.params.cardId, hidden === true);
        return res.json({ success: true, message: hidden ? 'Card hidden' : 'Card shown', data: serializeForAuthor(updated) });
    } catch (error) {
        if (error.status === 404) return res.status(404).json({ success: false, message: error.message });
        console.error('Error toggling flashcard visibility:', error);
        return res.status(400).json({ success: false, message: error.message || 'Unable to update card' });
    }
});

router.post('/student/:setId/cards/:cardId/report', async (req, res) => {
    try {
        const { courseId, reason, comment } = req.body;
        if (!courseId) return res.status(400).json({ success: false, message: 'courseId is required' });
        const db = req.app.locals.db;
        const course = await requireStudentCourse(db, req, res, courseId);
        if (!course) return;

        const existing = await StudentFlashcardSet.getSetById(db, req.params.setId);
        assertSetBelongsToCourse(existing, courseId);
        if (existing.isPrivate === true && existing.authorId !== req.user.userId) {
            return res.status(404).json({ success: false, message: 'Flashcard set not found' });
        }

        await StudentFlashcardSet.addPeerReport(db, req.params.setId, req.params.cardId, {
            reason,
            comment,
            reporterId: req.user.userId,
            reporterName: req.user.displayName || req.user.username
        });
        return res.json({ success: true, message: 'Report sent to the card author' });
    } catch (error) {
        if (error.status === 404) return res.status(404).json({ success: false, message: error.message });
        console.error('Error reporting flashcard:', error);
        return res.status(400).json({ success: false, message: error.message || 'Unable to report card' });
    }
});

router.put('/student/:setId/cards/:cardId/reports/:reportId/dismiss', async (req, res) => {
    try {
        const { courseId } = req.body;
        if (!courseId) return res.status(400).json({ success: false, message: 'courseId is required' });
        const db = req.app.locals.db;
        const course = await requireStudentCourse(db, req, res, courseId);
        if (!course) return;

        const existing = await StudentFlashcardSet.getSetById(db, req.params.setId);
        assertSetBelongsToCourse(existing, courseId);

        const updated = await StudentFlashcardSet.dismissPeerReport(db, req.params.setId, req.user.userId, req.params.cardId, req.params.reportId);
        return res.json({ success: true, message: 'Report dismissed', data: serializeForAuthor(updated) });
    } catch (error) {
        if (error.status === 404) return res.status(404).json({ success: false, message: error.message });
        console.error('Error dismissing report:', error);
        return res.status(400).json({ success: false, message: error.message || 'Unable to dismiss report' });
    }
});

/**
 * Quizlet-style "Still learning" / "Know it" tracking (#785). Per-viewer,
 * not author-only like toggleCardHidden - any enrolled student practicing a
 * shared Class Set needs their own mastery against cards they don't own.
 */
router.get('/student/:setId/mastery', async (req, res) => {
    try {
        const { courseId } = req.query;
        if (!courseId) return res.status(400).json({ success: false, message: 'courseId is required' });
        const db = req.app.locals.db;
        const course = await requireStudentCourse(db, req, res, courseId);
        if (!course) return;

        const existing = await StudentFlashcardSet.getSetById(db, req.params.setId);
        assertSetBelongsToCourse(existing, courseId);
        if (existing.isPrivate === true && existing.authorId !== req.user.userId) {
            return res.status(404).json({ success: false, message: 'Flashcard set not found' });
        }

        const mastery = await StudentFlashcardMastery.getMastery(db, req.user.userId, req.params.setId);
        return res.json({ success: true, data: (mastery && mastery.cardMastery) || {} });
    } catch (error) {
        if (error.status === 404) return res.status(404).json({ success: false, message: error.message });
        console.error('Error loading flashcard mastery:', error);
        return res.status(500).json({ success: false, message: 'Unable to load progress' });
    }
});

router.put('/student/:setId/cards/:cardId/mastery', async (req, res) => {
    try {
        const { courseId, rating } = req.body;
        if (!courseId) return res.status(400).json({ success: false, message: 'courseId is required' });
        if (rating !== 'known' && rating !== 'learning') {
            return res.status(400).json({ success: false, message: 'rating must be "known" or "learning"' });
        }
        const db = req.app.locals.db;
        const course = await requireStudentCourse(db, req, res, courseId);
        if (!course) return;

        const existing = await StudentFlashcardSet.getSetById(db, req.params.setId);
        assertSetBelongsToCourse(existing, courseId);
        if (existing.isPrivate === true && existing.authorId !== req.user.userId) {
            return res.status(404).json({ success: false, message: 'Flashcard set not found' });
        }
        const cardExists = (existing.cards || []).some(card => card.cardId === req.params.cardId);
        if (!cardExists) return res.status(404).json({ success: false, message: 'Card not found' });

        const mastery = await StudentFlashcardMastery.markCard(db, {
            studentId: req.user.userId,
            setId: req.params.setId,
            courseId,
            cardId: req.params.cardId,
            rating
        });
        return res.json({ success: true, data: (mastery && mastery.cardMastery) || {} });
    } catch (error) {
        if (error.status === 404) return res.status(404).json({ success: false, message: error.message });
        console.error('Error saving flashcard mastery:', error);
        return res.status(500).json({ success: false, message: 'Unable to save progress' });
    }
});

/**
 * Starred cards (#784). A star is the viewer's own bookmark, so the only
 * permission needed is being able to view the set - the same visibility
 * rule as mastery above (a private set is its author's alone).
 */
router.get('/student/:setId/favorites', async (req, res) => {
    try {
        const { courseId } = req.query;
        if (!courseId) return res.status(400).json({ success: false, message: 'courseId is required' });
        const db = req.app.locals.db;
        const course = await requireStudentCourse(db, req, res, courseId);
        if (!course) return;

        const existing = await StudentFlashcardSet.getSetById(db, req.params.setId);
        assertSetBelongsToCourse(existing, courseId);
        if (existing.isPrivate === true && existing.authorId !== req.user.userId) {
            return res.status(404).json({ success: false, message: 'Flashcard set not found' });
        }

        const cardIds = await StudentFlashcardFavorite.getFavoriteCardIds(db, req.user.userId, req.params.setId);
        return res.json({ success: true, data: { cardIds } });
    } catch (error) {
        if (error.status === 404) return res.status(404).json({ success: false, message: error.message });
        console.error('Error loading starred flashcards:', error);
        return res.status(500).json({ success: false, message: 'Unable to load starred cards' });
    }
});

router.put('/student/:setId/cards/:cardId/favorite', async (req, res) => {
    try {
        const { courseId, favorited } = req.body;
        if (!courseId) return res.status(400).json({ success: false, message: 'courseId is required' });
        if (typeof favorited !== 'boolean') {
            return res.status(400).json({ success: false, message: 'favorited must be a boolean' });
        }
        const db = req.app.locals.db;
        const course = await requireStudentCourse(db, req, res, courseId);
        if (!course) return;

        const existing = await StudentFlashcardSet.getSetById(db, req.params.setId);
        assertSetBelongsToCourse(existing, courseId);
        if (existing.isPrivate === true && existing.authorId !== req.user.userId) {
            return res.status(404).json({ success: false, message: 'Flashcard set not found' });
        }
        const cardExists = (existing.cards || []).some(card => card.cardId === req.params.cardId);
        if (!cardExists) return res.status(404).json({ success: false, message: 'Card not found' });

        const result = await StudentFlashcardFavorite.setFavorite(db, {
            studentId: req.user.userId,
            setId: req.params.setId,
            courseId,
            cardId: req.params.cardId,
            favorited
        });
        const cardIds = (result && Array.isArray(result.cardIds)) ? result.cardIds : [];
        return res.json({ success: true, data: { cardIds } });
    } catch (error) {
        if (error.status === 404) return res.status(404).json({ success: false, message: error.message });
        console.error('Error saving starred flashcard:', error);
        return res.status(500).json({ success: false, message: 'Unable to save star' });
    }
});

// ================= Instructor / permitted-TA endpoints =================

router.get('/instructor', async (req, res) => {
    try {
        const { courseId } = req.query;
        if (!courseId) return res.status(400).json({ success: false, message: 'courseId is required' });
        const db = req.app.locals.db;
        if (!(await requireFlashcardSetStaff(db, req, res, courseId))) return;

        // A private set is the author's own study material, not shared with
        // the class - moderation only applies to what's actually public.
        const sets = await StudentFlashcardSet.listSetsForCourse(db, courseId);
        const visible = sets.filter(set => set.isPrivate !== true);
        return res.json({ success: true, data: visible.map(serializeForInstructor) });
    } catch (error) {
        console.error('Error listing flashcard sets for instructor:', error);
        return res.status(500).json({ success: false, message: 'Unable to load flashcard sets' });
    }
});

router.get('/instructor/:setId', async (req, res) => {
    try {
        const { courseId } = req.query;
        if (!courseId) return res.status(400).json({ success: false, message: 'courseId is required' });
        const db = req.app.locals.db;
        if (!(await requireFlashcardSetStaff(db, req, res, courseId))) return;

        const set = await StudentFlashcardSet.getSetById(db, req.params.setId);
        assertSetBelongsToCourse(set, courseId);
        assertSetVisibleToStaff(set);
        return res.json({ success: true, data: serializeForInstructor(set) });
    } catch (error) {
        if (error.status === 404) return res.status(404).json({ success: false, message: error.message });
        console.error('Error loading flashcard set for instructor:', error);
        return res.status(500).json({ success: false, message: 'Unable to load flashcard set' });
    }
});

router.post('/instructor/:setId/cards/:cardId/flag', async (req, res) => {
    try {
        const { courseId, reason, note } = req.body;
        if (!courseId) return res.status(400).json({ success: false, message: 'courseId is required' });
        const db = req.app.locals.db;
        if (!(await requireFlashcardSetStaff(db, req, res, courseId))) return;

        const existing = await StudentFlashcardSet.getSetById(db, req.params.setId);
        assertSetBelongsToCourse(existing, courseId);
        assertSetVisibleToStaff(existing);

        const updated = await StudentFlashcardSet.instructorFlagCard(db, req.params.setId, req.params.cardId, {
            reason,
            note,
            flaggedBy: req.user.userId,
            flaggedByName: req.user.displayName || req.user.username
        });
        return res.json({ success: true, message: 'Card flagged and hidden from classmates', data: serializeForInstructor(updated) });
    } catch (error) {
        if (error.status === 404) return res.status(404).json({ success: false, message: error.message });
        console.error('Error flagging flashcard:', error);
        return res.status(400).json({ success: false, message: error.message || 'Unable to flag card' });
    }
});

router.post('/instructor/:setId/cards/:cardId/approve', async (req, res) => {
    try {
        const { courseId } = req.body;
        if (!courseId) return res.status(400).json({ success: false, message: 'courseId is required' });
        const db = req.app.locals.db;
        if (!(await requireFlashcardSetStaff(db, req, res, courseId))) return;

        const existing = await StudentFlashcardSet.getSetById(db, req.params.setId);
        assertSetBelongsToCourse(existing, courseId);
        assertSetVisibleToStaff(existing);

        const updated = await StudentFlashcardSet.instructorReapproveCard(db, req.params.setId, req.params.cardId, req.user.userId);
        return res.json({ success: true, message: 'Card approved and visible again', data: serializeForInstructor(updated) });
    } catch (error) {
        if (error.status === 404) return res.status(404).json({ success: false, message: error.message });
        console.error('Error approving flashcard:', error);
        return res.status(400).json({ success: false, message: error.message || 'Unable to approve card' });
    }
});

router.post('/instructor/:setId/cards/:cardId/reflag', async (req, res) => {
    try {
        const { courseId, reason, note } = req.body;
        if (!courseId) return res.status(400).json({ success: false, message: 'courseId is required' });
        const db = req.app.locals.db;
        if (!(await requireFlashcardSetStaff(db, req, res, courseId))) return;

        const existing = await StudentFlashcardSet.getSetById(db, req.params.setId);
        assertSetBelongsToCourse(existing, courseId);
        assertSetVisibleToStaff(existing);

        const updated = await StudentFlashcardSet.instructorReflagCard(db, req.params.setId, req.params.cardId, {
            reason,
            note,
            flaggedBy: req.user.userId,
            flaggedByName: req.user.displayName || req.user.username
        });
        return res.json({ success: true, message: 'Card re-flagged', data: serializeForInstructor(updated) });
    } catch (error) {
        if (error.status === 404) return res.status(404).json({ success: false, message: error.message });
        console.error('Error re-flagging flashcard:', error);
        return res.status(400).json({ success: false, message: error.message || 'Unable to re-flag card' });
    }
});

module.exports = router;
