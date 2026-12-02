const EXTENSION_NAME = 'outfit-tracker';
const METADATA_KEY = 'outfit_tracker_v1';
const USER_CHAR_KEY = '__user__';

let selectedCharKey = null;
let isScanning = false;
let saveDebounceTimer = null;

/**
 * Ensures chatMetadata has a valid structure for this chat.
 * Structure: {
 *   characters: {
 *     [charKey]: {
 *       name: string,
 *       unclothed: boolean,
 *       conditionNote: string,
 *       items: Array<{ id, name, status, notes }>
 *     }
 *   },
 *   panelPos: { left: number, top: number } | null,
 *   snapshots: { [msgIndex]: { preState: object, swipes: { [swipeId]: object } } }
 * }
 */
function getOutfitState() {
    const { chatMetadata } = SillyTavern.getContext();
    if (!chatMetadata[METADATA_KEY]) {
        chatMetadata[METADATA_KEY] = { characters: {}, panelPos: null, snapshots: {} };
    }
    const state = chatMetadata[METADATA_KEY];
    if (!state.characters) state.characters = {};
    if (!state.snapshots) state.snapshots = {};
    return state;
}

function cloneCharactersState(charactersObj) {
    return JSON.parse(JSON.stringify(charactersObj || {}));
}

async function persistOutfitState() {
    const context = SillyTavern.getContext();

    // Keep current swipe snapshot in sync with manual edits
    if (Array.isArray(context.chat) && context.chat.length > 0) {
        const lastIdx = context.chat.length - 1;
        const lastMsg = context.chat[lastIdx];
        const swipeId = lastMsg?.swipe_id ?? 0;
        const state = getOutfitState();
        if (state.snapshots[lastIdx]) {
            state.snapshots[lastIdx].swipes[swipeId] = cloneCharactersState(state.characters);
        }
    }

    if (typeof context.saveMetadata === 'function') {
        await context.saveMetadata();
    } else if (typeof window.saveMetadata === 'function') {
        await window.saveMetadata();
    }

    if (typeof context.saveChat === 'function') {
        await context.saveChat();
    } else if (typeof window.saveChatConditional === 'function') {
        await window.saveChatConditional();
    }

    updatePromptInjection();
}

function schedulePersistOutfitState() {
    if (saveDebounceTimer) {
        clearTimeout(saveDebounceTimer);
    }
    saveDebounceTimer = setTimeout(async () => {
        saveDebounceTimer = null;
        await persistOutfitState();
    }, 350);
}

/**
 * Resolves active AI characters plus the current user Persona in 1-on-1 or group chat.
 */
function getActiveCharacters() {
    const context = SillyTavern.getContext();
    const active = [];

    if (context.groupId) {
        const group = context.groups.find((g) => g.id === context.groupId);
        if (group && Array.isArray(group.members)) {
            for (const avatar of group.members) {
                const char = context.characters.find((c) => c.avatar === avatar);
                if (char) {
                    active.push({ key: char.avatar, name: char.name, rawName: char.name, isUser: false, charObj: char });
                }
            }
        }
    } else if (context.characterId !== undefined && context.characters[context.characterId]) {
        const char = context.characters[context.characterId];
        active.push({ key: char.avatar, name: char.name, rawName: char.name, isUser: false, charObj: char });
    }

    const personaName = (context.name1 || 'Persona').trim();
    active.push({
        key: USER_CHAR_KEY,
        name: `${personaName} (Persona)`,
        rawName: personaName,
        isUser: true,
        charObj: null,
    });

    return active;
}

function ensureCharacterEntry(charKey, charName) {
    const state = getOutfitState();
    if (!state.characters[charKey]) {
        state.characters[charKey] = {
            name: charName,
            unclothed: false,
            conditionNote: '',
            items: [],
        };
    } else {
        state.characters[charKey].name = charName;
        if (typeof state.characters[charKey].unclothed !== 'boolean') {
            state.characters[charKey].unclothed = false;
        }
        if (typeof state.characters[charKey].conditionNote !== 'string') {
            state.characters[charKey].conditionNote = '';
        }
        if (!Array.isArray(state.characters[charKey].items)) {
            state.characters[charKey].items = [];
        }
    }
    return state.characters[charKey];
}

/**
 * Retrieves descriptive text for either an AI character card or the active user Persona.
 */
function getCharacterSourceText(target) {
    const context = SillyTavern.getContext();

    if (target.isUser) {
        const pu = context.powerUserSettings || window.power_user || {};
        const activeAvatar = pu.default_persona || window.user_avatar;
        const fromMap = activeAvatar && pu.persona_descriptions?.[activeAvatar]?.description;
        const desc = pu.persona_description || fromMap || '';
        const firstMsg = context.chat?.[0]?.is_user ? context.chat[0].mes : '';
        return [desc, firstMsg].filter(Boolean).join('\n\n').trim();
    }

    const char = target.charObj;
    if (!char) return '';
    const parts = [
        char.description ? `Description:\n${char.description}` : '',
        char.first_mes ? `Opening Message:\n${char.first_mes}` : '',
    ].filter(Boolean);

    return parts.join('\n\n').trim();
}

/**
 * Seeds the currently selected character or Persona's outfit from their card/persona description.
 */
async function seedOutfitFromDescription() {
    if (isScanning || !selectedCharKey) return;
    const context = SillyTavern.getContext();
    const activeChars = getActiveCharacters();
    const target = activeChars.find((c) => c.key === selectedCharKey);
    if (!target) return;

    const sourceText = getCharacterSourceText(target);
    if (!sourceText) {
        toastr?.warning?.(`No description found for ${target.rawName} to extract an outfit from.`);
        return;
    }

    const charState = ensureCharacterEntry(target.key, target.name);

    const quietPrompt = [
        `Extract ${target.rawName}'s initial/default worn clothing, armor, and notable accessories from the profile text below.`,
        `Profile text:\n"""\n${sourceText.slice(0, 3500)}\n"""`,
        `Return ONLY valid JSON matching this exact schema (no markdown fences, no commentary):`,
        `{"items":[{"name":"string","status":"worn","notes":"string"}]}`,
        `Include specific details (color, style, condition, how it is worn) in "notes" if mentioned. If no clothing is mentioned, return {"items":[]}.`,
    ].join('\n');

    isScanning = true;
    $('#ot-seed-btn, #ot-scan-btn').prop('disabled', true);

    try {
        const rawResponse = await context.generateQuietPrompt({
            quietPrompt,
            quietToLoud: false,
            skipWIAN: true,
        });

        const parsed = extractJsonObject(rawResponse);
        if (parsed && Array.isArray(parsed.items)) {
            charState.items = parsed.items
                .map((item) => ({
                    id: crypto.randomUUID(),
                    name: String(item.name || '').trim(),
                    status: String(item.status || 'worn').trim(),
                    notes: String(item.notes || '').trim(),
                }))
                .filter((item) => item.name.length > 0);

            if (charState.items.length > 0) {
                charState.unclothed = false;
            }

            await persistOutfitState();
            renderUI();
            toastr?.success?.(`Seeded ${charState.items.length} outfit item(s) for ${target.rawName}.`);
        }
    } catch (err) {
        console.error(`[${EXTENSION_NAME}] Failed to seed outfit:`, err);
    } finally {
        isScanning = false;
        $('#ot-seed-btn, #ot-scan-btn').prop('disabled', false);
    }
}

/**
 * Injects a concise outfit and status block into the prompt via setExtensionPrompt.
 */
function updatePromptInjection() {
    const context = SillyTavern.getContext();
    const { setExtensionPrompt, extension_prompt_types, extension_prompt_roles } = context;
    const shouldInject = $('#ot-inject-prompt').prop('checked');
    const promptType = extension_prompt_types?.IN_CHAT ?? 1;
    const promptRole = extension_prompt_roles?.SYSTEM ?? 0;

    if (!shouldInject) {
        setExtensionPrompt(EXTENSION_NAME, '', promptType, 1);
        return;
    }

    const activeChars = getActiveCharacters();
    const state = getOutfitState();
    const lines = [];

    for (const { key, name } of activeChars) {
        const entry = state.characters[key];
        if (!entry) continue;

        const segments = [];
        const noteText = (entry.conditionNote || '').trim();

        if (entry.unclothed) {
            segments.push('[unclothed / no clothing]');
        } else if (entry.items.length > 0) {
            const formatted = entry.items
                .map((item) => {
                    const status = item.status ? ` [${item.status}]` : '';
                    const notes = item.notes ? ` (${item.notes})` : '';
                    return `${item.name}${status}${notes}`;
                })
                .join(', ');
            segments.push(formatted);
        }

        if (noteText.length > 0) {
            segments.push(`Status: ${noteText}`);
        }

        if (segments.length > 0) {
            lines.push(`${name}: ${segments.join(' | ')}`);
        }
    }

    const block = lines.length > 0 ? `[Current Outfits & Status]\n${lines.join('\n')}` : '';
    setExtensionPrompt(
        EXTENSION_NAME,
        block,
        promptType,
        1,
        false,
        promptRole,
    );
}

/**
 * Runs a background quiet prompt to extract outfit and physical condition changes
 * from the latest message, recording swipe-safe snapshots.
 */
async function scanLatestMessageForChanges(isSwipe = false) {
    if (isScanning) return;
    const context = SillyTavern.getContext();
    if (!context.chat || context.chat.length === 0) return;

    const msgIndex = context.chat.length - 1;
    const lastMsg = context.chat[msgIndex];
    if (!lastMsg || !lastMsg.mes) return;

    const swipeId = lastMsg.swipe_id ?? 0;
    const state = getOutfitState();

    if (!state.snapshots[msgIndex]) {
        state.snapshots[msgIndex] = {
            preState: cloneCharactersState(state.characters),
            swipes: {},
        };
    }

    if (isSwipe && state.snapshots[msgIndex].swipes[swipeId]) {
        state.characters = cloneCharactersState(state.snapshots[msgIndex].swipes[swipeId]);
        await persistOutfitState();
        renderUI();
        return;
    }

    if (isSwipe) {
        state.characters = cloneCharactersState(state.snapshots[msgIndex].preState);
    }

    const activeChars = getActiveCharacters();
    if (activeChars.length === 0) return;

    const personaName = (context.name1 || '').trim();
    let target = activeChars.find((c) => !c.isUser && c.rawName === lastMsg.name);

    if (!target && (lastMsg.is_user || (personaName && lastMsg.name === personaName))) {
        target = activeChars.find((c) => c.isUser);
    }
    if (!target) {
        target = activeChars[0];
    }

    const charState = ensureCharacterEntry(target.key, target.name);

    const quietPrompt = [
        `Analyze the latest roleplay message and update ${target.rawName}'s current clothing/outfit state and physical condition note.`,
        `Current tracked state JSON: ${JSON.stringify({
            unclothed: charState.unclothed,
            conditionNote: charState.conditionNote,
            items: charState.items,
        })}`,
        `Latest message from ${lastMsg.name}: "${lastMsg.mes}"`,
        `Return ONLY valid JSON matching this exact schema (no markdown fences, no commentary):`,
        `{"unclothed":boolean,"conditionNote":"string","items":[{"name":"string","status":"worn|adjusted|removed","notes":"string"}]}`,
        `Rules:`,
        `- Keep unchanged items and conditionNote intact.`,
        `- Update "conditionNote" for temporary non-clothing physical states (e.g., injuries, cuts, bandages, wet hair, dirt, exhaustion) ONLY if explicitly gained, changed, or healed in the message.`,
        `- If "unclothed" is currently true, keep "unclothed": true and do NOT invent clothing items unless the message explicitly describes ${target.rawName} putting clothing on.`,
        `- Set "unclothed": true ONLY if the message explicitly describes ${target.rawName} removing all clothing or being completely unclothed.`,
    ].join('\n');

    isScanning = true;
    $('#ot-seed-btn, #ot-scan-btn').prop('disabled', true);

    try {
        const rawResponse = await context.generateQuietPrompt({
            quietPrompt,
            quietToLoud: false,
            skipWIAN: true,
        });

        const parsed = extractJsonObject(rawResponse);
        if (parsed && typeof parsed === 'object') {
            if (typeof parsed.unclothed === 'boolean') {
                charState.unclothed = parsed.unclothed;
            }
            if (typeof parsed.conditionNote === 'string') {
                charState.conditionNote = parsed.conditionNote.trim();
            }
            if (Array.isArray(parsed.items)) {
                charState.items = parsed.items
                    .map((item) => ({
                        id: crypto.randomUUID(),
                        name: String(item.name || '').trim(),
                        status: String(item.status || 'worn').trim(),
                        notes: String(item.notes || '').trim(),
                    }))
                    .filter((item) => item.name.length > 0);
            }
        }

        state.snapshots[msgIndex].swipes[swipeId] = cloneCharactersState(state.characters);
        await persistOutfitState();
        renderUI();
    } catch (err) {
        console.error(`[${EXTENSION_NAME}] Failed to parse outfit update:`, err);
    } finally {
        isScanning = false;
        $('#ot-seed-btn, #ot-scan-btn').prop('disabled', false);
    }
}

/**
 * Safely extracts the first JSON object from LLM text output.
 */
function extractJsonObject(text) {
    if (!text) return null;
    const cleaned = text.replace(/```json|```/gi, '').trim();
    const firstBrace = cleaned.indexOf('{');
    const lastBrace = cleaned.lastIndexOf('}');
    if (firstBrace === -1 || lastBrace === -1 || lastBrace <= firstBrace) return null;

    try {
        return JSON.parse(cleaned.slice(firstBrace, lastBrace + 1));
    } catch {
        return null;
    }
}

/**
 * Applies saved panel position from chatMetadata, or resets to default top-right.
 */
function applySavedPanelPosition() {
    const state = getOutfitState();
    const panel = $('#outfit-tracker-sidebar')[0];
    if (!panel) return;

    if (state.panelPos && typeof state.panelPos.left === 'number' && typeof state.panelPos.top === 'number') {
        const maxLeft = Math.max(0, window.innerWidth - panel.offsetWidth - 8);
        const maxTop = Math.max(0, window.innerHeight - panel.offsetHeight - 8);
        const clampedLeft = Math.min(Math.max(8, state.panelPos.left), maxLeft);
        const clampedTop = Math.min(Math.max(8, state.panelPos.top), maxTop);

        panel.style.setProperty('left', `${clampedLeft}px`, 'important');
        panel.style.setProperty('top', `${clampedTop}px`, 'important');
        panel.style.setProperty('right', 'auto', 'important');
    } else {
        panel.style.removeProperty('left');
        panel.style.removeProperty('right');
        panel.style.setProperty('top', '60px', 'important');
    }
}

/**
 * Enables dragging the sidebar via its header bar and saves position on release.
 */
function initDragBehavior() {
    const panel = document.getElementById('outfit-tracker-sidebar');
    const header = panel?.querySelector('.outfit-tracker-header');
    if (!panel || !header) return;

    let isDragging = false;
    let offsetX = 0;
    let offsetY = 0;

    header.addEventListener('pointerdown', (e) => {
        if (e.target.closest('button')) return;
        isDragging = true;
        header.classList.add('dragging');
        header.setPointerCapture(e.pointerId);

        const rect = panel.getBoundingClientRect();
        offsetX = e.clientX - rect.left;
        offsetY = e.clientY - rect.top;

        panel.style.setProperty('left', `${rect.left}px`, 'important');
        panel.style.setProperty('top', `${rect.top}px`, 'important');
        panel.style.setProperty('right', 'auto', 'important');
    });

    header.addEventListener('pointermove', (e) => {
        if (!isDragging) return;
        const maxLeft = Math.max(8, window.innerWidth - panel.offsetWidth - 8);
        const maxTop = Math.max(8, window.innerHeight - panel.offsetHeight - 8);
        const nextLeft = Math.min(Math.max(8, e.clientX - offsetX), maxLeft);
        const nextTop = Math.min(Math.max(8, e.clientY - offsetY), maxTop);

        panel.style.setProperty('left', `${nextLeft}px`, 'important');
        panel.style.setProperty('top', `${nextTop}px`, 'important');
    });

    const finishDrag = async (e) => {
        if (!isDragging) return;
        isDragging = false;
        header.classList.remove('dragging');
        if (header.hasPointerCapture?.(e.pointerId)) {
            header.releasePointerCapture(e.pointerId);
        }

        const rect = panel.getBoundingClientRect();
        const state = getOutfitState();
        state.panelPos = {
            left: Math.round(rect.left),
            top: Math.round(rect.top),
        };
        await persistOutfitState();
    };

    header.addEventListener('pointerup', finishDrag);
    header.addEventListener('pointercancel', finishDrag);
}

function renderUI() {
    const activeChars = getActiveCharacters();
    const tabsEl = $('#ot-character-tabs');
    const itemsEl = $('#ot-items-container');
    tabsEl.empty();
    itemsEl.empty();

    if (activeChars.length === 0) {
        itemsEl.append('<small style="opacity:0.7;">Open a character or group chat to track outfits.</small>');
        return;
    }

    if (!selectedCharKey || !activeChars.some((c) => c.key === selectedCharKey)) {
        selectedCharKey = activeChars[0].key;
    }

    for (const char of activeChars) {
        ensureCharacterEntry(char.key, char.name);
        const tab = $('<div class="ot-tab"></div>')
            .text(char.name)
            .toggleClass('active', char.key === selectedCharKey)
            .on('click', () => {
                selectedCharKey = char.key;
                renderUI();
            });
        tabsEl.append(tab);
    }

    const currentEntry = getOutfitState().characters[selectedCharKey];
    if (!currentEntry) return;

    // Per-character status note & unclothed toggle box
    const statusBox = $('<div class="ot-char-status-box"></div>');
    const toggleRow = $('<div class="ot-char-status-row"></div>');

    const unclothedLabel = $('<label class="checkbox_label" style="margin:0; cursor:pointer;"></label>');
    const unclothedCheckbox = $('<input type="checkbox" />')
        .prop('checked', Boolean(currentEntry.unclothed))
        .on('change', async (e) => {
            currentEntry.unclothed = e.target.checked;
            await persistOutfitState();
            renderUI();
        });
    unclothedLabel.append(unclothedCheckbox, $('<span> Unclothed (no clothing)</span>'));
    toggleRow.append(unclothedLabel);

    const conditionInput = $('<input type="text" placeholder="Status / physical note (e.g., cut on shoulder, bandage on cheek)" />')
        .val(currentEntry.conditionNote || '')
        .on('input', (e) => {
            currentEntry.conditionNote = e.target.value;
            schedulePersistOutfitState();
        })
        .on('change', async (e) => {
            currentEntry.conditionNote = e.target.value;
            await persistOutfitState();
        });

    statusBox.append(toggleRow, conditionInput);
    itemsEl.append(statusBox);

    // Clothing items list (dimmed when unclothed is toggled on, preserving items if toggled back off)
    const clothingListWrapper = $('<div style="display:flex; flex-direction:column; gap:6px;"></div>')
        .toggleClass('ot-items-dimmed', Boolean(currentEntry.unclothed));

    if (currentEntry.items.length === 0) {
        const emptyHint = currentEntry.unclothed
            ? 'Marked as unclothed. Stored clothing items are inactive.'
            : 'No items tracked yet. Click "+ Add Item", "Seed", or "Sync".';
        clothingListWrapper.append(`<small style="opacity:0.7;">${emptyHint}</small>`);
    } else {
        currentEntry.items.forEach((item, idx) => {
            const card = $('<div class="ot-item-card"></div>');
            const topRow = $('<div class="ot-item-row"></div>');

            const nameInput = $('<input type="text" placeholder="Item (e.g., Leather jacket)" />')
                .val(item.name)
                .on('input', (e) => {
                    item.name = e.target.value;
                    schedulePersistOutfitState();
                })
                .on('change', async (e) => {
                    item.name = e.target.value;
                    await persistOutfitState();
                });

            const statusInput = $('<input type="text" style="max-width:85px;" placeholder="Status" />')
                .val(item.status)
                .on('input', (e) => {
                    item.status = e.target.value;
                    schedulePersistOutfitState();
                })
                .on('change', async (e) => {
                    item.status = e.target.value;
                    await persistOutfitState();
                });

            const delBtn = $('<button class="menu_button" title="Remove item"><i class="fa-solid fa-trash"></i></button>')
                .on('click', async () => {
                    currentEntry.items.splice(idx, 1);
                    await persistOutfitState();
                    renderUI();
                });

            const notesInput = $('<input type="text" class="ot-notes" placeholder="Notes (e.g., unbuttoned, mud on hem)" />')
                .val(item.notes)
                .on('input', (e) => {
                    item.notes = e.target.value;
                    schedulePersistOutfitState();
                })
                .on('change', async (e) => {
                    item.notes = e.target.value;
                    await persistOutfitState();
                });

            topRow.append(nameInput, statusInput, delBtn);
            card.append(topRow, notesInput);
            clothingListWrapper.append(card);
        });
    }

    itemsEl.append(clothingListWrapper);
}

const SIDEBAR_HTML = `
<div id="outfit-tracker-sidebar" class="outfit-tracker-drawer">
    <div class="outfit-tracker-header">
        <span><i class="fa-solid fa-shirt"></i> Outfit Tracker</span>
        <div class="outfit-tracker-controls">
            <button id="ot-seed-btn" class="menu_button" title="Extract initial outfit from selected character or Persona description">
                <i class="fa-solid fa-seedling"></i> Seed
            </button>
            <button id="ot-scan-btn" class="menu_button" title="Scan last message for outfit changes">
                <i class="fa-solid fa-wand-magic-sparkles"></i> Sync
            </button>
            <button id="ot-toggle-btn" class="menu_button" title="Hide Sidebar">
                <i class="fa-solid fa-xmark"></i>
            </button>
        </div>
    </div>

    <div class="outfit-tracker-options">
        <label class="checkbox_label">
            <input type="checkbox" id="ot-auto-scan" checked />
            <span>Auto-sync on AI reply</span>
        </label>
        <label class="checkbox_label">
            <input type="checkbox" id="ot-inject-prompt" checked />
            <span>Inject into prompt</span>
        </label>
    </div>

    <div id="ot-character-tabs" class="outfit-tracker-tabs"></div>
    <div id="ot-items-container" class="outfit-tracker-items"></div>

    <div class="outfit-tracker-footer">
        <button id="ot-add-item-btn" class="menu_button" style="width: 100%;">
            <i class="fa-solid fa-plus"></i> Add Item
        </button>
    </div>
</div>
`;

jQuery(async () => {
    const context = SillyTavern.getContext();

    $('#outfit-tracker-sidebar').remove();
    $('body').append(SIDEBAR_HTML);

    const drawerHtml = `
        <div id="outfit-tracker-drawer-settings" class="inline-drawer">
            <div class="inline-drawer-toggle inline-drawer-header">
                <b>Outfit Tracker</b>
                <div class="inline-drawer-icon fa-solid fa-circle-chevron-down down"></div>
            </div>
            <div class="inline-drawer-content">
                <button id="ot-show-sidebar-btn" class="menu_button" style="width: 100%; white-space: normal;">
                    Show / Hide Floating Sidebar
                </button>
            </div>
        </div>
    `;
    $('#outfit-tracker-drawer-settings').remove();
    $('#extensions_settings').append(drawerHtml);

    const toggleSidebar = () => {
        $('#outfit-tracker-sidebar').toggleClass('collapsed');
    };

    $('#ot-show-sidebar-btn').on('click', toggleSidebar);
    $('#ot-toggle-btn').on('click', toggleSidebar);

    $('#ot-seed-btn').on('click', () => seedOutfitFromDescription());
    $('#ot-scan-btn').on('click', () => scanLatestMessageForChanges(false));
    $('#ot-inject-prompt').on('change', () => updatePromptInjection());

    $('#ot-add-item-btn').on('click', async () => {
        if (!selectedCharKey) return;
        const entry = getOutfitState().characters[selectedCharKey];
        entry.unclothed = false;
        entry.items.push({
            id: crypto.randomUUID(),
            name: 'New item',
            status: 'worn',
            notes: '',
        });
        await persistOutfitState();
        renderUI();
    });

    context.eventSource.on(context.event_types.CHAT_CHANGED, () => {
        selectedCharKey = null;
        applySavedPanelPosition();
        renderUI();
        updatePromptInjection();
    });

    if (context.event_types.CHAT_LOADED) {
        context.eventSource.on(context.event_types.CHAT_LOADED, () => {
            renderUI();
            updatePromptInjection();
        });
    }

    context.eventSource.on(context.event_types.CHARACTER_MESSAGE_RENDERED, async () => {
        if ($('#ot-auto-scan').prop('checked')) {
            await scanLatestMessageForChanges(false);
        }
    });

    if (context.event_types.MESSAGE_SWIPED) {
        context.eventSource.on(context.event_types.MESSAGE_SWIPED, async () => {
            const lastIdx = context.chat?.length ? context.chat.length - 1 : -1;
            const state = getOutfitState();
            const swipeId = context.chat?.[lastIdx]?.swipe_id ?? 0;

            if (lastIdx >= 0 && state.snapshots[lastIdx]) {
                if (state.snapshots[lastIdx].swipes[swipeId]) {
                    state.characters = cloneCharactersState(state.snapshots[lastIdx].swipes[swipeId]);
                    await persistOutfitState();
                    renderUI();
                } else {
                    state.characters = cloneCharactersState(state.snapshots[lastIdx].preState);
                    await persistOutfitState();
                    renderUI();
                }
            }
        });
    }

    if (context.event_types.MESSAGE_DELETED) {
        context.eventSource.on(context.event_types.MESSAGE_DELETED, async (deletedIndex) => {
            const state = getOutfitState();
            if (typeof deletedIndex === 'number' && state.snapshots[deletedIndex]) {
                state.characters = cloneCharactersState(state.snapshots[deletedIndex].preState);
                for (const key of Object.keys(state.snapshots)) {
                    if (Number(key) >= deletedIndex) {
                        delete state.snapshots[key];
                    }
                }
                await persistOutfitState();
                renderUI();
            }
        });
    }

    initDragBehavior();
    applySavedPanelPosition();
    renderUI();
    updatePromptInjection();
    console.log(`[${EXTENSION_NAME}] Loaded successfully.`);
});
