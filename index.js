const EXTENSION_NAME = 'outfit-tracker';
const METADATA_KEY = 'outfit_tracker_v1';
const USER_CHAR_KEY = '__user__';

let selectedCharKey = null;
let isScanning = false;

/**
 * Ensures chatMetadata has a valid structure for this chat.
 * Structure: {
 *   characters: { [charKey]: { name: string, items: Array<{ id, name, status, notes }> } },
 *   panelPos: { left: number, top: number } | null
 * }
 */
function getOutfitState() {
    const { chatMetadata } = SillyTavern.getContext();
    if (!chatMetadata[METADATA_KEY]) {
        chatMetadata[METADATA_KEY] = { characters: {}, panelPos: null };
    }
    if (!chatMetadata[METADATA_KEY].characters) {
        chatMetadata[METADATA_KEY].characters = {};
    }
    return chatMetadata[METADATA_KEY];
}

async function persistOutfitState() {
    const { saveMetadata } = SillyTavern.getContext();
    await saveMetadata();
    updatePromptInjection();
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
                    active.push({ key: char.avatar, name: char.name, isUser: false });
                }
            }
        }
    } else if (context.characterId !== undefined && context.characters[context.characterId]) {
        const char = context.characters[context.characterId];
        active.push({ key: char.avatar, name: char.name, isUser: false });
    }

    const personaName = (context.name1 || 'Persona').trim();
    active.push({
        key: USER_CHAR_KEY,
        name: `${personaName} (Persona)`,
        rawName: personaName,
        isUser: true,
    });

    return active;
}

function ensureCharacterEntry(charKey, charName) {
    const state = getOutfitState();
    if (!state.characters[charKey]) {
        state.characters[charKey] = {
            name: charName,
            items: [],
        };
    } else {
        state.characters[charKey].name = charName;
    }
    return state.characters[charKey];
}

/**
 * Injects a concise outfit block into the prompt via setExtensionPrompt.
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
        if (!entry || entry.items.length === 0) continue;

        const formatted = entry.items
            .map((item) => {
                const status = item.status ? ` [${item.status}]` : '';
                const notes = item.notes ? ` (${item.notes})` : '';
                return `${item.name}${status}${notes}`;
            })
            .join(', ');

        lines.push(`${name}: ${formatted}`);
    }

    const block = lines.length > 0 ? `[Current Outfits]\n${lines.join('\n')}` : '';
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
 * Runs a background quiet prompt to extract outfit changes from the latest message.
 */
async function scanLatestMessageForChanges() {
    if (isScanning) return;
    const context = SillyTavern.getContext();
    if (!context.chat || context.chat.length === 0) return;

    const lastMsg = context.chat[context.chat.length - 1];
    if (!lastMsg || !lastMsg.mes) return;

    const activeChars = getActiveCharacters();
    if (activeChars.length === 0) return;

    const personaName = (context.name1 || '').trim();
    let target = activeChars.find((c) => !c.isUser && c.name === lastMsg.name);

    if (!target && (lastMsg.is_user || (personaName && lastMsg.name === personaName))) {
        target = activeChars.find((c) => c.isUser);
    }
    if (!target) {
        target = activeChars[0];
    }

    const charState = ensureCharacterEntry(target.key, target.name);

    const quietPrompt = [
        `Analyze the latest roleplay message and update ${target.name}'s current clothing/outfit state.`,
        `Current tracked outfit JSON: ${JSON.stringify(charState.items)}`,
        `Latest message from ${lastMsg.name}: "${lastMsg.mes}"`,
        `Return ONLY valid JSON matching this exact schema (no markdown fences, no commentary):`,
        `{"items":[{"name":"string","status":"worn|adjusted|removed","notes":"string"}]}`,
        `Keep unchanged items intact. Update status/notes or add/remove items ONLY if explicitly indicated in the message.`,
    ].join('\n');

    isScanning = true;
    $('#ot-scan-btn').prop('disabled', true);

    try {
        const rawResponse = await context.generateQuietPrompt({
            quietPrompt,
            quietToLoud: false,
            skipWIAN: true,
        });

        const parsed = extractJsonObject(rawResponse);
        if (parsed && Array.isArray(parsed.items)) {
            charState.items = parsed.items.map((item) => ({
                id: crypto.randomUUID(),
                name: String(item.name || '').trim(),
                status: String(item.status || 'worn').trim(),
                notes: String(item.notes || '').trim(),
            })).filter((item) => item.name.length > 0);

            await persistOutfitState();
            renderUI();
        }
    } catch (err) {
        console.error(`[${EXTENSION_NAME}] Failed to parse outfit update:`, err);
    } finally {
        isScanning = false;
        $('#ot-scan-btn').prop('disabled', false);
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
    if (!currentEntry || currentEntry.items.length === 0) {
        itemsEl.append('<small style="opacity:0.7;">No items tracked yet. Click "+ Add Item" or "Sync".</small>');
        return;
    }

    currentEntry.items.forEach((item, idx) => {
        const card = $('<div class="ot-item-card"></div>');
        const topRow = $('<div class="ot-item-row"></div>');

        const nameInput = $('<input type="text" placeholder="Item (e.g., Leather jacket)" />')
            .val(item.name)
            .on('change', async (e) => {
                item.name = e.target.value;
                await persistOutfitState();
            });

        const statusInput = $('<input type="text" style="max-width:85px;" placeholder="Status" />')
            .val(item.status)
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
            .on('change', async (e) => {
                item.notes = e.target.value;
                await persistOutfitState();
            });

        topRow.append(nameInput, statusInput, delBtn);
        card.append(topRow, notesInput);
        itemsEl.append(card);
    });
}

const SIDEBAR_HTML = `
<div id="outfit-tracker-sidebar" class="outfit-tracker-drawer">
    <div class="outfit-tracker-header">
        <span><i class="fa-solid fa-shirt"></i> Outfit Tracker</span>
        <div class="outfit-tracker-controls">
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

    $('#ot-scan-btn').on('click', () => scanLatestMessageForChanges());
    $('#ot-inject-prompt').on('change', () => updatePromptInjection());

    $('#ot-add-item-btn').on('click', async () => {
        if (!selectedCharKey) return;
        const entry = getOutfitState().characters[selectedCharKey];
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
        renderUI();
        updatePromptInjection();
        applySavedPanelPosition();
    });

    context.eventSource.on(context.event_types.CHARACTER_MESSAGE_RENDERED, async () => {
        if ($('#ot-auto-scan').prop('checked')) {
            await scanLatestMessageForChanges();
        }
    });

    initDragBehavior();
    applySavedPanelPosition();
    renderUI();
    updatePromptInjection();
    console.log(`[${EXTENSION_NAME}] Loaded successfully.`);
});
