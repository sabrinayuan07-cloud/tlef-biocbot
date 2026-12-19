/**
 * TA Hub JavaScript
 * Handles Teaching Assistant management functionality
 */

let currentTAs = [];
let instructorCourses = [];
let taToRemove = null;
let taSearchQuery = '';
// courseId when removing a TA from just one course, null for the
// remove-from-all-courses flow - both share the same confirmation modal.
let taRemoveScope = null;
let taPermissions = {}; // Store TA permissions for each course
let rolePresets = {}; // { presetName: { materials, questions, ... } }, loaded once from the server
let taPermissionsLoadFailed = new Set(); // courseIds whose permissions fetch failed this load

/**
 * Per-TA request counter so a fast toggle followed by another doesn't let
 * the first PUT's (slower) response land after the second's and overwrite
 * the UI with stale permissions/role label. Each call to
 * updateTAPermission/applyRolePreset for a given TA bumps this and stamps
 * its own response; only the response matching the *current* value is
 * applied to the cache/DOM.
 */
let taRequestSeq = {};

const PERMISSION_LABELS = {
    materials: 'Course Materials',
    questions: 'Question Bank',
    flags: 'Flagged Content',
    roster: 'Student Roster',
    transcripts: 'Student Transcripts',
    settings: 'Course Settings'
};

// ROLE_PRESET_LABELS comes from common/scripts/auth.js (window.ROLE_PRESET_LABELS).

/**
 * The named role presets a TA can be assigned in one action. Fetched once
 * so the dropdown never hardcodes its own copy of what a preset expands to
 * - src/services/permissions.js is the single source of truth.
 */
async function loadRolePresets() {
    try {
        const response = await authenticatedFetch('/api/courses/permissions/presets');
        if (response.ok) {
            const result = await response.json();
            if (result.success) {
                rolePresets = result.data.presets || {};
            }
        }
    } catch (error) {
        console.error('Error loading role presets:', error);
    }
}

document.addEventListener('DOMContentLoaded', async function() {
    // Wait for authentication to be ready
    await waitForAuth();

    // Check if user is a TA and redirect them to TA courses page
    if (typeof isTA === 'function' && isTA()) {
        console.log('🔄 [TA_HUB] User is a TA, redirecting to TA courses page...');
        window.location.href = '/ta/courses';
        return;
    }

    // Initialize TA Hub functionality
    initializeTAHub();

    // Load instructor courses
    await loadInstructorCourses();

    // Load role presets and current TAs
    await loadRolePresets();
    populateBatchTAPresetOptions();
    await loadCurrentTAs();
});

/**
 * Initialize TA Hub functionality
 */
function initializeTAHub() {
    // Initialize form handlers
    initializeFormHandlers();
    
    // Initialize modal handlers
    initializeModalHandlers();
    
    // Hide onboarding tab for TAs
    hideOnboardingTabForTAs();
}

/**
 * Initialize form event handlers
 */
function initializeFormHandlers() {
    const taSearchInput = document.getElementById('ta-search-input');
    const taSearchClear = document.getElementById('ta-search-clear');
    const taSearchForm = taSearchInput ? taSearchInput.closest('form') : null;
    if (taSearchForm) {
        taSearchForm.addEventListener('submit', (event) => event.preventDefault());
    }
    if (taSearchInput) {
        taSearchInput.addEventListener('input', () => {
            taSearchQuery = taSearchInput.value;
            if (taSearchClear) {
                taSearchClear.hidden = taSearchQuery.length === 0;
            }
            displayTAs();
        });
    }
    if (taSearchClear) {
        taSearchClear.addEventListener('click', () => {
            taSearchQuery = '';
            if (taSearchInput) {
                taSearchInput.value = '';
                taSearchInput.focus();
            }
            taSearchClear.hidden = true;
            displayTAs();
        });
    }

    // Bulk permission-preset controls (#690)
    const selectAllTAs = document.getElementById('batch-select-all-tas');
    if (selectAllTAs) {
        selectAllTAs.addEventListener('change', () => handleSelectAllTAsChange(selectAllTAs.checked));
    }
    const batchApplyBtn = document.getElementById('batch-apply-ta-preset');
    if (batchApplyBtn) {
        batchApplyBtn.addEventListener('click', batchApplyPresetToSelectedTAs);
    }
    const batchCancelTABtn = document.getElementById('batch-cancel-ta-selection');
    if (batchCancelTABtn) {
        batchCancelTABtn.addEventListener('click', cancelTASelection);
    }
}

/**
 * Initialize modal event handlers
 */
function initializeModalHandlers() {
    // Remove TA modal handlers
    const confirmRemoveBtn = document.getElementById('confirm-remove-ta');
    if (confirmRemoveBtn) {
        confirmRemoveBtn.addEventListener('click', handleRemoveTA);
    }
    
    // Close modal when clicking outside
    const modal = document.getElementById('remove-ta-modal');
    if (modal) {
        modal.addEventListener('click', (e) => {
            if (e.target === modal) {
                closeRemoveTAModal();
            }
        });
    }
}

// Removed TA creation functions - TA Hub is now view-only

/**
 * Hide onboarding tab on TA Hub page (for all users)
 */
function hideOnboardingTabForTAs() {
    // Hide onboarding tab for all users on TA Hub page since TAs don't go through onboarding
    const onboardingTab = document.querySelector('nav.main-nav ul li a[href="/instructor/onboarding"]');
    if (onboardingTab) {
        // Hide the entire list item containing the onboarding link
        const onboardingListItem = onboardingTab.parentElement;
        if (onboardingListItem) {
            onboardingListItem.style.display = 'none';
            console.log('✅ [TA_HUB] Hidden onboarding tab on TA Hub page');
        }
    }
}

/**
 * Load instructor courses
 */
async function loadInstructorCourses() {
    try {
        const instructorId = getCurrentInstructorId();
        if (!instructorId) {
            console.error('No instructor ID found. User not authenticated.');
            return;
        }
        
        const response = await authenticatedFetch(`/api/onboarding/instructor/${instructorId}`);
        
        if (!response.ok) {
            throw new Error(`HTTP error! status: ${response.status}`);
        }
        
        const result = await response.json();
        instructorCourses = result.data?.courses || [];
        
        // Populate course select
        const courseSelect = document.getElementById('ta-course-select');
        if (courseSelect) {
            courseSelect.innerHTML = '<option value="">Select a course...</option>';
            instructorCourses.forEach(course => {
                const option = document.createElement('option');
                option.value = course.courseId;
                option.textContent = course.courseName;
                courseSelect.appendChild(option);
            });
        }
        
        console.log('Instructor courses loaded:', instructorCourses);
        
    } catch (error) {
        console.error('Error loading instructor courses:', error);
        showNotification('Error loading courses. Please try again.', 'error');
    }
}

/**
 * Load current TAs assigned to instructor's courses
 */
async function loadCurrentTAs() {
    try {
        // Check authentication status (avoid calling undefined helpers)
        console.log('Current user:', currentUser);
        console.log('Role:', currentUser && currentUser.role);
        
        // Get selected course ID from URL or localStorage
        const urlParams = new URLSearchParams(window.location.search);
        const courseIdFromUrl = urlParams.get('courseId');
        const courseIdFromStorage = localStorage.getItem('selectedCourseId');
        const selectedCourseId = courseIdFromUrl || courseIdFromStorage;
        
        // Get TAs assigned to instructor's courses
        const instructorId = getCurrentInstructorId();
        if (!instructorId) {
            console.error('No instructor ID found');
            return;
        }
        
        // Get instructor's courses first
        const coursesResponse = await authenticatedFetch(`/api/onboarding/instructor/${instructorId}`);
        if (!coursesResponse.ok) {
            throw new Error(`Failed to fetch instructor courses: ${coursesResponse.status}`);
        }
        
        const coursesResult = await coursesResponse.json();
        let courses = coursesResult.data?.courses || [];
        
        // Filter to only selected course if one is selected — but only when the
        // saved/URL course actually matches a course the instructor owns. A
        // stale selectedCourseId (e.g. left over from another role/session)
        // should not blank out the TA list.
        if (selectedCourseId) {
            const filtered = courses.filter(course => course.courseId === selectedCourseId);
            if (filtered.length > 0) {
                courses = filtered;
                console.log('Filtering TAs to selected course:', selectedCourseId);
            } else {
                console.log('Ignoring stale selectedCourseId (no matching instructor course):', selectedCourseId);
            }
        }
        
        if (courses.length === 0) {
            console.log('No courses found for instructor');
            currentTAs = [];
            displayTAs();
            displayCourseTAs();
            return;
        }
        
        // Get all TAs first, then filter by those assigned to courses
        const allTAsResponse = await authenticatedFetch('/api/auth/tas');
        if (!allTAsResponse.ok) {
            throw new Error(`Failed to fetch all TAs: ${allTAsResponse.status}`);
        }
        
        const allTAsResult = await allTAsResponse.json();
        const allTAsData = allTAsResult.data || [];
        console.log('All TAs in system:', allTAsData);
        
        // Collect TAs assigned to instructor's courses
        const assignedTAs = new Map();
        
        for (const course of courses) {
            console.log(`Course ${course.courseName} (${course.courseId}):`, course.tas);
            if (course.tas && course.tas.length > 0) {
                for (const taId of course.tas) {
                    console.log(`Looking for TA: ${taId}`);
                    // Find this TA in the all TAs data
                    const taData = allTAsData.find(ta => ta.userId === taId);
                    if (taData) {
                        console.log(`Found TA data for ${taId}:`, taData);
                        assignedTAs.set(taId, {
                            ...taData,
                            courseName: course.courseName,
                            courseId: course.courseId
                        });
                    } else {
                        console.log(`TA ${taId} not found in all TAs data`);
                    }
                }
            } else {
                console.log(`Course ${course.courseName} has no TAs`);
            }
        }
        
        currentTAs = Array.from(assignedTAs.values());
        console.log('TAs assigned to instructor courses:', currentTAs);
        
        // Load TA permissions for each course
        await loadTAPermissions();
        
        // Display TAs
        displayTAs();
        
        // Display course TA assignments
        displayCourseTAs();
        
    } catch (error) {
        console.error('Error loading TAs:', error);
        showNotification('Error loading TAs. Please try again.', 'error');
    }
}

/**
 * Load TA permissions for all courses
 */
async function loadTAPermissions() {
    taPermissionsLoadFailed.clear();
    try {
        // Load permissions for each course
        for (const course of instructorCourses) {
            try {
                const response = await authenticatedFetch(`/api/courses/${course.courseId}/ta-permissions`);

                if (response.ok) {
                    const result = await response.json();
                    if (result.success) {
                        taPermissions[course.courseId] = result.data.taPermissions || {};
                        continue;
                    }
                }
                // A failed fetch here must not be displayed the same as a
                // TA with every permission denied - mark it so displayTAs
                // can render a distinct "couldn't load" state instead of
                // checkboxes that look like deliberate fail-closed access.
                taPermissionsLoadFailed.add(course.courseId);
            } catch (courseError) {
                console.error(`Error loading TA permissions for course ${course.courseId}:`, courseError);
                taPermissionsLoadFailed.add(course.courseId);
            }
        }

        console.log('TA permissions loaded:', taPermissions);
    } catch (error) {
        console.error('Error loading TA permissions:', error);
    }
}

/**
 * Display TAs in the grid
 */
function displayTAs() {
    const tasContainer = document.getElementById('tas-container');
    
    if (!tasContainer) {
        console.error('TAs container not found');
        return;
    }
    
    if (currentTAs.length === 0) {
        tasContainer.innerHTML = `
            <div class="no-tas-message">
                <h3>No Teaching Assistants</h3>
                <p>Create TA accounts to get started with course management.</p>
            </div>
        `;
        updateBatchTAControlsUI();
        return;
    }

    const query = taSearchQuery.trim().toLowerCase();
    const tasToRender = query
        ? currentTAs.filter(ta => (ta.displayName || ta.username || ta.userId || '').toLowerCase().includes(query))
        : currentTAs;

    if (tasToRender.length === 0) {
        tasContainer.innerHTML = '<p>No TAs match your search.</p>';
        updateBatchTAControlsUI();
        return;
    }

    // Create TA cards with permission controls
    tasContainer.innerHTML = tasToRender.map(ta => {
        const coursePermissions = taPermissions[ta.courseId] || {};
        // Default is now fail-closed (no keys set) rather than the old
        // fail-open {canAccessCourses:true, canAccessFlags:true} - matches
        // the server's default for a TA with no permissions record yet.
        const permissions = coursePermissions[ta.userId] || {};
        // Escaped once here: displayName/username/email/courseName are all
        // user-supplied (profile fields, course name), and this template
        // goes straight into innerHTML below.
        const displayLabel = escapeHTML(ta.displayName || ta.username || ta.userId);
        const roleLabel = permissions.roleLabel || 'custom';

        const checkboxes = window.TA_PERMISSION_KEYS.map(key => `
                        <label class="permission-toggle">
                            <span class="toggle-switch">
                                <input type="checkbox"
                                       id="${key}-permission-${ta.userId}"
                                       ${permissions[key] ? 'checked' : ''}
                                       onchange="updateTAPermission('${ta.courseId}', '${ta.userId}', '${key}', this.checked)">
                                <span class="toggle-slider"></span>
                            </span>
                            <span class="toggle-label">${PERMISSION_LABELS[key]}</span>
                        </label>`).join('');

        const presetOptions = Object.keys(rolePresets).map(presetName =>
            `<option value="${presetName}" ${roleLabel === presetName ? 'selected' : ''}>${ROLE_PRESET_LABELS[presetName] || presetName}</option>`
        ).join('');

        return `
            <div class="ta-card" data-ta-id="${ta.userId}">
                <div class="ta-header">
                    <label class="ta-select-label">
                        <input type="checkbox" class="ta-select-checkbox" data-ta-id="${ta.userId}" data-course-id="${escapeHTML(ta.courseId)}"
                               onchange="toggleTASelection(this.checked)">
                        <span class="visually-hidden">Select ${displayLabel}</span>
                    </label>
                    <h3 class="ta-name">${displayLabel}</h3>
                    <span class="ta-role">TA</span>
                </div>
                <div class="ta-info">
                    <p><strong>Username:</strong> ${escapeHTML(ta.username)}</p>
                    <p><strong>Email:</strong> ${escapeHTML(ta.email) || 'Not provided'}</p>
                    <p><strong>Course:</strong> ${escapeHTML(ta.courseName) || 'Unknown'}</p>
                    <p><strong>Joined:</strong> ${ta.createdAt ? new Date(ta.createdAt).toLocaleDateString() : 'Unknown'}</p>
                </div>

                <!-- Permission Controls -->
                <div class="ta-permissions">
                    <h4>Permissions</h4>
                    ${taPermissionsLoadFailed.has(ta.courseId) ? `
                    <p class="permissions-load-error">
                        Couldn't load this TA's permissions. <a href="#" onclick="loadCurrentTAs(); return false;">Retry</a>
                    </p>` : `
                    <label class="role-preset-picker">
                        <span class="toggle-label">Role</span>
                        <select onchange="applyRolePreset('${ta.courseId}', '${ta.userId}', this.value)">
                            <option value="custom" ${roleLabel === 'custom' ? 'selected' : ''} disabled>${ROLE_PRESET_LABELS.custom}</option>
                            ${presetOptions}
                        </select>
                    </label>
                    <div class="permission-controls">${checkboxes}
                    </div>`}
                </div>

                <div class="ta-actions">
                    <button type="button" class="btn-small btn-secondary" onclick="openRemoveFromCourseModal('${ta.userId}')">Remove from this course<span class="visually-hidden">: ${displayLabel}</span></button>
                    <button type="button" class="btn-small btn-danger" onclick="openRemoveTAModal('${ta.userId}')">Remove from all courses<span class="visually-hidden">: ${displayLabel}</span></button>
                </div>
            </div>
        `;
    }).join('');

    updateBatchTAControlsUI();
}

/**
 * Display course TA assignments
 */
function displayCourseTAs() {
    const courseTAsContainer = document.getElementById('course-tas-container');
    
    if (!courseTAsContainer) {
        console.error('Course TAs container not found');
        return;
    }
    
    if (instructorCourses.length === 0) {
        courseTAsContainer.innerHTML = '<p>No courses available.</p>';
        return;
    }
    
    // For now, show a simple list
    // In a real implementation, this would show which TAs are assigned to which courses
    courseTAsContainer.innerHTML = instructorCourses.map(course => `
        <div class="course-ta-item">
            <div class="course-ta-info">
                <h4>${course.courseName}</h4>
                <p>Course ID: ${course.courseId}</p>
            </div>
        </div>
    `).join('');
}

/**
 * Open remove TA modal. Takes only taId - not also the display name - so
 * the caller never has to interpolate a user-supplied displayName into an
 * inline onclick string (a single quote in the name would otherwise break
 * out of that string literal); the name is looked up here instead.
 */
function openRemoveTAModal(taId) {
    taToRemove = taId;
    taRemoveScope = null;
    const ta = currentTAs.find(t => t.userId === taId);
    const taName = ta ? (ta.displayName || ta.username || ta.userId) : taId;
    showRemoveTAModal(taName, ' from all courses?', 'Remove from all courses');
}

/**
 * Open the remove-TA modal scoped to just the course this card is showing,
 * leaving the TA in place in any other course they're assigned to - the
 * counterpart to the global "Remove from all courses" button above it.
 */
function openRemoveFromCourseModal(taId) {
    const ta = currentTAs.find(t => t.userId === taId);
    if (!ta) return;
    taToRemove = taId;
    taRemoveScope = ta.courseId;
    const taName = ta.displayName || ta.username || ta.userId;
    showRemoveTAModal(taName, ` from ${ta.courseName || 'this course'}? They will stay a TA in any other courses.`, 'Remove from this course');
}

/**
 * Shared by both remove flows - builds the confirmation text via DOM nodes,
 * not innerHTML, so taName can't inject markup. The confirm button's label
 * also reflects the scope (#799), matching the button that opened it, since
 * the two remove actions have very different blast radii.
 */
function showRemoveTAModal(taName, trailingText, confirmLabel) {
    const modal = document.getElementById('remove-ta-modal');
    if (!modal) return;
    modal.classList.add('show');
    a11yModal.open(modal, { onRequestClose: closeRemoveTAModal });
    const modalBody = modal.querySelector('.modal-body p');
    if (modalBody) {
        modalBody.textContent = '';
        modalBody.append('Are you sure you want to remove ');
        const nameEl = document.createElement('strong');
        nameEl.textContent = taName;
        modalBody.append(nameEl);
        modalBody.append(trailingText);
    }
    const confirmBtn = document.getElementById('confirm-remove-ta');
    if (confirmBtn) {
        confirmBtn.textContent = confirmLabel;
    }
}

/**
 * Close remove TA modal
 */
function closeRemoveTAModal() {
    const modal = document.getElementById('remove-ta-modal');
    if (modal) {
        a11yModal.close(modal);
        modal.classList.remove('show');
    }
    taToRemove = null;
    taRemoveScope = null;
}

/**
 * Handle remove TA
 */
async function handleRemoveTA() {
    if (!taToRemove) {
        showNotification('No TA selected for removal.', 'error');
        return;
    }
    
    try {
        const endpoint = taRemoveScope
            ? `/api/courses/${taRemoveScope}/tas/${taToRemove}`
            : `/api/auth/tas/${taToRemove}`;
        const response = await authenticatedFetch(endpoint, {
            method: 'DELETE'
        });

        if (!response.ok) {
            const errorData = await response.json();
            throw new Error(errorData.message || 'Failed to remove TA');
        }

        showNotification(
            taRemoveScope ? 'TA removed from course successfully!' : 'TA removed successfully!',
            'success'
        );
        closeRemoveTAModal();
        await loadCurrentTAs();
        
    } catch (error) {
        console.error('Error removing TA:', error);
        showNotification(`Error removing TA: ${error.message}`, 'error');
    }
}

/**
 * Toggle a single TA permission. The PUT route accepts a partial body, so
 * this sends just the one changed key rather than reading the current five
 * other flags and re-sending all six - removes the read-modify-write race
 * between two toggles in flight that the old merge-then-PUT dance had.
 */
async function updateTAPermission(courseId, taId, permissionKey, value) {
    const requestSeq = (taRequestSeq[taId] || 0) + 1;
    taRequestSeq[taId] = requestSeq;
    const isStale = () => taRequestSeq[taId] !== requestSeq;

    try {
        const response = await authenticatedFetch(`/api/courses/${courseId}/ta-permissions/${taId}`, {
            method: 'PUT',
            headers: {
                'Content-Type': 'application/json'
            },
            body: JSON.stringify({ [permissionKey]: value })
        });

        if (!response.ok) {
            throw new Error(`HTTP error! status: ${response.status}`);
        }

        const result = await response.json();

        if (result.success) {
            // A newer toggle/preset for this TA fired while this one was in
            // flight - its own resolution (success or failure) owns the
            // cache and DOM now; applying this older response would stomp it.
            if (isStale()) return;

            applyPermissionsToCache(courseId, taId, result.data.permissions, result.data.roleLabel);
            renderRolePickerForTA(taId, result.data.roleLabel);
            // Sync every checkbox from the authoritative response, not just
            // the one just toggled: a legacy-shaped record migrates its
            // other five flags server-side on this same PUT (see
            // updateTAPermissions), so their displayed state can change too.
            window.TA_PERMISSION_KEYS.forEach(key => {
                const checkbox = document.getElementById(`${key}-permission-${taId}`);
                if (checkbox) checkbox.checked = !!result.data.permissions[key];
            });

            const permissionName = PERMISSION_LABELS[permissionKey] || permissionKey;
            const action = value ? 'enabled' : 'disabled';
            const ta = currentTAs.find(t => t.userId === taId);
            const displayLabel = ta ? (ta.displayName || ta.username || ta.userId) : taId;
            showNotification(`${permissionName} access ${action} for TA: ${displayLabel}`, 'success');
        } else {
            throw new Error(result.message || 'Failed to update TA permission');
        }

    } catch (error) {
        console.error('Error updating TA permission:', error);
        if (isStale()) return;

        showNotification(`Error updating permission: ${error.message}`, 'error');

        // Revert the checkbox state
        const checkbox = document.getElementById(`${permissionKey}-permission-${taId}`);
        if (checkbox) {
            checkbox.checked = !value;
        }
    }
}

/**
 * Apply a named role preset (its full six-flag set) to a TA in one action.
 */
async function applyRolePreset(courseId, taId, presetName) {
    const requestSeq = (taRequestSeq[taId] || 0) + 1;
    taRequestSeq[taId] = requestSeq;
    const isStale = () => taRequestSeq[taId] !== requestSeq;

    // Captured before the request so a failure can put the <select> back to
    // what it displayed before this change was attempted - the browser's
    // native <select> already shows presetName the instant the user picks
    // it, so without this the dropdown and the (untouched, still-old)
    // checkboxes would show two different roles after a failed PUT.
    const previousRoleLabel = (taPermissions[courseId] && taPermissions[courseId][taId] && taPermissions[courseId][taId].roleLabel) || 'custom';

    try {
        const response = await authenticatedFetch(`/api/courses/${courseId}/ta-permissions/${taId}`, {
            method: 'PUT',
            headers: {
                'Content-Type': 'application/json'
            },
            body: JSON.stringify({ role: presetName })
        });

        if (!response.ok) {
            throw new Error(`HTTP error! status: ${response.status}`);
        }

        const result = await response.json();

        if (result.success) {
            if (isStale()) return;

            applyPermissionsToCache(courseId, taId, result.data.permissions, result.data.roleLabel);
            renderRolePickerForTA(taId, result.data.roleLabel);
            window.TA_PERMISSION_KEYS.forEach(key => {
                const checkbox = document.getElementById(`${key}-permission-${taId}`);
                if (checkbox) checkbox.checked = !!result.data.permissions[key];
            });
            const ta = currentTAs.find(t => t.userId === taId);
            const displayLabel = ta ? (ta.displayName || ta.username || ta.userId) : taId;
            showNotification(`Applied "${ROLE_PRESET_LABELS[presetName] || presetName}" role to TA: ${displayLabel}`, 'success');
        } else {
            throw new Error(result.message || 'Failed to apply role preset');
        }
    } catch (error) {
        console.error('Error applying role preset:', error);
        if (isStale()) return;

        showNotification(`Error applying role: ${error.message}`, 'error');
        renderRolePickerForTA(taId, previousRoleLabel);
    }
}

function applyPermissionsToCache(courseId, taId, permissions, roleLabel) {
    if (!taPermissions[courseId]) {
        taPermissions[courseId] = {};
    }
    taPermissions[courseId][taId] = { ...permissions, roleLabel };
}

function renderRolePickerForTA(taId, roleLabel) {
    const select = document.querySelector(`.ta-card[data-ta-id="${taId}"] .role-preset-picker select`);
    if (select) select.value = roleLabel;
}

/**
 * Bulk permission-preset assignment (#690): selection + "select all" + a
 * preset dropdown + Apply to Selected / Cancel. Mirrors the Flagged Content
 * batch-resolve pattern - fans out over the existing single-TA
 * ta-permissions endpoint (the same one applyRolePreset uses) rather than a
 * new bulk route, then does one full reload instead of N individual
 * per-TA success toasts.
 */
function toggleTASelection() {
    updateBatchTAControlsUI();
}

function getSelectedTAs() {
    return Array.from(document.querySelectorAll('.ta-select-checkbox:checked'))
        .map(checkbox => ({ taId: checkbox.dataset.taId, courseId: checkbox.dataset.courseId }));
}

function updateBatchTAControlsUI() {
    const checkboxes = Array.from(document.querySelectorAll('.ta-select-checkbox'));
    const checkedCount = checkboxes.filter(checkbox => checkbox.checked).length;

    const countEl = document.getElementById('batch-ta-selection-count');
    if (countEl) countEl.textContent = `${checkedCount} selected`;

    const applyBtn = document.getElementById('batch-apply-ta-preset');
    const cancelBtn = document.getElementById('batch-cancel-ta-selection');
    if (applyBtn) applyBtn.disabled = checkedCount === 0;
    if (cancelBtn) cancelBtn.disabled = checkedCount === 0;

    const selectAll = document.getElementById('batch-select-all-tas');
    if (selectAll) {
        selectAll.checked = checkboxes.length > 0 && checkedCount === checkboxes.length;
        selectAll.indeterminate = checkedCount > 0 && checkedCount < checkboxes.length;
    }
}

function handleSelectAllTAsChange(checked) {
    document.querySelectorAll('.ta-select-checkbox').forEach(checkbox => {
        checkbox.checked = checked;
    });
    updateBatchTAControlsUI();
}

// Apply/Cancel disable themselves once the selection is cleared, which
// would drop keyboard focus to the page. Move it to the always-enabled
// "Select all" checkbox at the start of the same toolbar.
function focusTASelectAll() {
    document.getElementById('batch-select-all-tas')?.focus();
}

function cancelTASelection() {
    document.querySelectorAll('.ta-select-checkbox').forEach(checkbox => {
        checkbox.checked = false;
    });
    updateBatchTAControlsUI();
    focusTASelectAll();
}

function populateBatchTAPresetOptions() {
    const select = document.getElementById('batch-ta-preset-select');
    if (!select) return;
    select.innerHTML = Object.keys(rolePresets).map(presetName =>
        `<option value="${presetName}">${ROLE_PRESET_LABELS[presetName] || presetName}</option>`
    ).join('');
}

async function batchApplyPresetToSelectedTAs() {
    const selected = getSelectedTAs();
    if (selected.length === 0) return;

    const presetSelect = document.getElementById('batch-ta-preset-select');
    const presetName = presetSelect ? presetSelect.value : '';
    if (!presetName) return;

    const presetLabel = ROLE_PRESET_LABELS[presetName] || presetName;
    const confirmed = await confirmDialog(
        `Apply "${presetLabel}" to ${selected.length} selected TA${selected.length === 1 ? '' : 's'}?`,
        { title: 'Apply Permission Preset', confirmLabel: 'Apply' }
    );
    if (!confirmed) return;

    const applyBtn = document.getElementById('batch-apply-ta-preset');
    const cancelBtn = document.getElementById('batch-cancel-ta-selection');
    if (applyBtn) applyBtn.disabled = true;
    if (cancelBtn) cancelBtn.disabled = true;

    // The bulk endpoint is scoped to one course, but a selection can span
    // several courses a TA is assigned to - group by course so the common
    // case (one course selected) collapses to exactly one request, while a
    // mixed selection is still bounded by the number of distinct courses
    // instead of the number of TAs.
    const taIdsByCourseId = new Map();
    selected.forEach(({ taId, courseId }) => {
        if (!taIdsByCourseId.has(courseId)) taIdsByCourseId.set(courseId, []);
        taIdsByCourseId.get(courseId).push(taId);
    });

    const results = await Promise.allSettled(Array.from(taIdsByCourseId.entries()).map(([courseId, taIds]) =>
        authenticatedFetch(`/api/courses/${courseId}/ta-permissions`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ taIds, role: presetName })
        }).then(async response => {
            const result = await response.json().catch(() => ({}));
            if (!response.ok || !result.success) throw new Error(result.message || `HTTP ${response.status}`);
            return result.data;
        })
    ));

    let succeeded = 0;
    let failed = 0;
    results.forEach(result => {
        if (result.status === 'fulfilled') {
            succeeded += result.value.succeeded.length;
            failed += result.value.failed.length;
        } else {
            failed += 1; // whole course-group request failed (network/auth error, not a per-TA one)
        }
    });

    if (failed === 0) {
        showNotification(`Applied "${presetLabel}" to ${succeeded} TA${succeeded === 1 ? '' : 's'}.`, 'success');
    } else if (succeeded === 0) {
        showNotification(`Failed to apply "${presetLabel}" to the selected TAs. Please try again.`, 'error');
    } else {
        showNotification(`Applied to ${succeeded}, ${failed} failed. Please retry the failed ones.`, 'warning');
    }

    await loadCurrentTAs();
    updateBatchTAControlsUI();
    focusTASelectAll();
}


/**
 * Wait for authentication to be initialized
 * @returns {Promise<void>}
 */
async function waitForAuth() {
    // Wait for auth.js to initialize
    let attempts = 0;
    const maxAttempts = 50; // 5 seconds max wait
    
    while (attempts < maxAttempts) {
        if (typeof getCurrentInstructorId === 'function' && getCurrentInstructorId()) {
            console.log('✅ [AUTH] Instructor Authentication ready');
            return;
        }
        
        // Wait 100ms before next attempt
        await new Promise(resolve => setTimeout(resolve, 100));
        attempts++;
    }
    
    console.warn('⚠️ [AUTH] Instructor Authentication not ready after 5 seconds, proceeding anyway');
}
