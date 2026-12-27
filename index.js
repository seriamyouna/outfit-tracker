const EXTENSION_NAME = 'outfit-tracker';
const METADATA_KEY = 'outfit_tracker_v1';
const USER_CHAR_KEY = '__user__';
const CUSTOM_STATUS_VALUE = '__custom__';

const DEFAULT_SETTINGS = {
    autoSyncAI: true,
    autoSyncUser: false,
    injectPrompt: true,
    sidebarCollapsed: false,
    injectionPosition: 1, // 1 = IN_CHAT, 0 = BEFORE_PROMPT (AFTER_MAIN), 2 = BEFORE_MAIN
    injectionDepth: 1,
    injectionRole: 0, // 0 = SYSTEM, 1 = USER, 2 = ASSISTANT
    promptHeader: '[Current Outfits & Status]',
    unclothedText: '[unclothed / no clothing]',
    statusPrefix: 'Status:',
    statusPresets: ['worn', 'adjusted', 'removed', 'damaged'],
    // Keyed by character avatar filename or '__user__'
    // { [charKey]: { defaultPresetId: string | null, presets: Array<{ id, name, items }> } }
    characterPresets: {},
};

let selectedCharKey = null;
let selectedPresetCharKey = null;
let isScanning = false;
let saveDebounceTimer = null;

/**
 * Loads and normalizes global extension settings stored in SillyTavern's extensionSettings.
 */
function getSettings() {
    const context = SillyTavern.getContext();
    if (!context.extensionSettings[EXTENSION_NAME]) {
        context.extensionSettings[EXTENSION_NAME] = structuredClone(DEFAULT_SETTINGS);
    }
    const settings = context.extensionSettings[EXTENSION_NAME];

    for (const [key, defaultVal] of Object.entries(DEFAULT_SETTINGS)) {
        if (settings[key] === undefined) {
            settings[key] = structuredClone(defaultVal);
        }
    }
    if (!Array.isArray(settings.statusPresets) || settings.statusPresets.length === 0) {
        settings.statusPresets = [...DEFAULT_SETTINGS.statusPresets];
    }
    if (!settings.characterPresets || typeof settings.characterPresets !== 'object') {
        settings.characterPresets = {};
    }
    return settings;
}

function saveSettings() {
    const context = SillyTavern.getContext();
    if (typeof context.saveSettingsDebounced === 'function') {
        context.saveSettingsDebounced();
    } else if (typeof window.saveSettingsDebounced === 'function') {
        window.saveSettingsDebounced();
    }
}

/**
 * Ensures chatMetadata has a valid structure for this chat.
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

/**
 * Returns or creates a character's entry in chatMetadata.
 * If newly created for this chat and a default preset exists for that character/Persona,
 * automatically applies the default preset.
 */
function ensureCharacterEntry(charKey, charName) {
    const state = getOutfitState();
    if (!state.characters[charKey]) {
        const settings = getSettings();
        const charPresetBucket = settings.characterPresets[charKey];
        let initialItems = [];

        if (charPresetBucket?.defaultPresetId && Array.isArray(charPresetBucket.presets)) {
            const defPreset = charPresetBucket.presets.find((p) => p.id === charPresetBucket.defaultPresetId);
            if (defPreset && Array.isArray(defPreset.items)) {
                initialItems = defPreset.items.map((item) => ({
                    id: crypto.randomUUID(),
                    name: String(item.name || '').trim(),
                    status: String(item.status || 'worn').trim(),
                    notes: String(item.notes || '').trim(),
                    isAccessory: Boolean(item.isAccessory),
                }));
            }
        }

        state.characters[charKey] = {
            name: charName,
            unclothed: false,
            conditionNote: '',
            items: initialItems,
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
        for (const item of state.characters[charKey].items) {
            if (typeof item.isAccessory !== 'boolean') {
                item.isAccessory = false;
            }
        }
    }
    return state.characters[charKey];
}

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
 * Calls SillyTavern's generateQuietPrompt using positional arguments
 * (quietPrompt, quietToLoud, skipWIAN, quietImage, quietName, responseLength)
 * and logs start/completion for easier debugging across generation backends.
 */
async function runQuietGeneration(promptText, maxTokens = 600) {
    const context = SillyTavern.getContext();
    const isTextCompletion = context.mainApi === 'textgenerationwebui';

    const formattedPrompt = isTextCompletion
        ? `[INST] ${promptText}\nOutput only a single raw JSON object with no markdown fences or extra text. [/INST]`
        : promptText;

    console.log(`[${EXTENSION_NAME}] Sending quiet prompt (mode=${context.mainApi}, len=${formattedPrompt.length})...`);

    let rawText = '';

    if (typeof context.generateRaw === 'function') {
        const rawResult = await context.generateRaw({
            prompt: formattedPrompt,
            quietToLoud: false,
            skipWIAN: true,
            responseLength: maxTokens,
        });
        console.log(`[${EXTENSION_NAME}] generateRaw returned:`, rawResult);
        if (typeof rawResult === 'string') {
            rawText = rawResult;
        }
    }

    if (!rawText && typeof context.generateQuietPrompt === 'function') {
        const result = await context.generateQuietPrompt({
            quietPrompt: formattedPrompt,
            quietToLoud: false,
            skipWIAN: true,
            responseLength: maxTokens,
        });
        console.log(`[${EXTENSION_NAME}] Quiet prompt returned:`, result);

        if (typeof result === 'string') {
            rawText = result;
        } else if (result && typeof result === 'object') {
            rawText = result.text ?? result.content ?? result.message ?? '';
        }
    }

    return rawText;
}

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
        `{"items":[{"name":"string","status":"worn","notes":"string","isAccessory":boolean}]}`,
        `Mark eyewear, jewelry, hairpins, watches, or small worn accessories with "isAccessory": true, and garments/armor/footwear with "isAccessory": false.`,
        `Include specific details (color, style, condition) in "notes" if mentioned. If no clothing is mentioned, return {"items":[]}.`,
    ].join('\n');

    isScanning = true;
    $('#ot-seed-btn, #ot-scan-btn').prop('disabled', true);

    try {
        const rawResponse = await runQuietGeneration(quietPrompt, 600);
        console.log(`[${EXTENSION_NAME}] Raw Seed response:`, rawResponse);

        if (!rawResponse || !String(rawResponse).trim()) {
            toastr?.warning?.('Seed returned an empty response from the model. Check your response length / stop strings.');
            return;
        }

        const parsed = extractJsonObject(rawResponse);
        if (!parsed || !Array.isArray(parsed.items)) {
            toastr?.error?.('Seed response did not contain valid JSON. Check the browser console (F12) for the raw output.');
            return;
        }

        charState.items = parsed.items
            .map((item) => ({
                id: crypto.randomUUID(),
                name: String(item.name || '').trim(),
                status: String(item.status || 'worn').trim(),
                notes: String(item.notes || '').trim(),
                isAccessory: Boolean(item.isAccessory),
            }))
            .filter((item) => item.name.length > 0);

        if (charState.items.some((i) => !i.isAccessory)) {
            charState.unclothed = false;
        }

        await persistOutfitState();
        renderUI();
        toastr?.success?.(`Seeded ${charState.items.length} outfit item(s) for ${target.rawName}.`);
    } catch (err) {
        console.error(`[${EXTENSION_NAME}] Failed to seed outfit:`, err);
        toastr?.error?.(`Seed failed: ${err.message || err}`);
    } finally {
        isScanning = false;
        $('#ot-seed-btn, #ot-scan-btn').prop('disabled', false);
    }
}

/**
 * Formats and injects active outfits, accessories, unclothed states, and physical condition notes
 * using the configured injection position, depth, role, and custom text templates.
 */
function updatePromptInjection() {
    const context = SillyTavern.getContext();
    const { setExtensionPrompt } = context;
    const settings = getSettings();

    const position = Number(settings.injectionPosition ?? 1);
    const depth = Math.max(0, Number(settings.injectionDepth ?? 1));
    const role = Number(settings.injectionRole ?? 0);

    if (!settings.injectPrompt) {
        setExtensionPrompt(EXTENSION_NAME, '', position, depth, false, role);
        return;
    }

    const activeChars = getActiveCharacters();
    const state = getOutfitState();
    const lines = [];

    const unclothedLabel = (settings.unclothedText || '[unclothed / no clothing]').trim();
    const statusPrefix = (settings.statusPrefix || 'Status:').trim();
    const headerText = (settings.promptHeader || '[Current Outfits & Status]').trim();

    for (const { key, name } of activeChars) {
        const entry = state.characters[key];
        if (!entry) continue;

        const segments = [];
        const noteText = (entry.conditionNote || '').trim();

        const formatItems = (list) =>
            list
                .map((item) => {
                    const status = item.status ? ` [${item.status}]` : '';
                    const notes = item.notes ? ` (${item.notes})` : '';
                    return `${item.name}${status}${notes}`;
                })
                .join(', ');

        if (entry.unclothed) {
            const activeAccessories = entry.items.filter((i) => i.isAccessory);
            if (activeAccessories.length > 0) {
                segments.push(`${unclothedLabel}, ${formatItems(activeAccessories)}`);
            } else {
                segments.push(unclothedLabel);
            }
        } else if (entry.items.length > 0) {
            segments.push(formatItems(entry.items));
        }

        if (noteText.length > 0) {
            segments.push(statusPrefix ? `${statusPrefix} ${noteText}` : noteText);
        }

        if (segments.length > 0) {
            lines.push(`${name}: ${segments.join(' | ')}`);
        }
    }

    const block = lines.length > 0
        ? (headerText ? `${headerText}\n${lines.join('\n')}` : lines.join('\n'))
        : '';

    setExtensionPrompt(
        EXTENSION_NAME,
        block,
        position,
        depth,
        false,
        role,
    );
}

/**
 * Scans the latest message for outfit and physical status updates.
 */
async function scanLatestMessageForChanges(isSwipe = false) {
    if (isScanning) return;
    const context = SillyTavern.getContext();
    if (!context.chat || context.chat.length === 0) {
        toastr?.info?.('No chat messages to sync yet.');
        return;
    }

    const msgIndex = context.chat.length - 1;
    const lastMsg = context.chat[msgIndex];
    if (!lastMsg || !lastMsg.mes) return;

    const swipeId = lastMsg.swipe_id ?? 0;
    const state = getOutfitState();
    const settings = getSettings();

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
    const allowedStatuses = settings.statusPresets.join('|');

    const quietPrompt = [
        `Analyze the latest roleplay message and update ${target.rawName}'s current clothing/outfit state and physical condition note.`,
        `Current tracked state JSON: ${JSON.stringify({
            unclothed: charState.unclothed,
            conditionNote: charState.conditionNote,
            items: charState.items,
        })}`,
        `Latest message from ${lastMsg.name}: "${lastMsg.mes}"`,
        `Return ONLY valid JSON matching this exact schema (no markdown fences, no commentary):`,
        `{"unclothed":boolean,"conditionNote":"string","items":[{"name":"string","status":"${allowedStatuses}","notes":"string","isAccessory":boolean}]}`,
        `Rules:`,
        `- Preserve existing items, "isAccessory" flags, and "conditionNote" unless explicitly changed in the message.`,
        `- Update "conditionNote" for temporary non-clothing physical states (e.g., injuries, cuts, bandages, wet hair, dirt, exhaustion) ONLY if explicitly gained, changed, or healed in the message.`,
        `- If "unclothed" is currently true, keep "unclothed": true and do NOT invent clothing items unless the message explicitly describes ${target.rawName} putting clothing on. Accessories ("isAccessory": true) stay worn even when unclothed unless explicitly removed.`,
        `- Set "unclothed": true ONLY if the message explicitly describes ${target.rawName} removing all clothing or being completely unclothed.`,
    ].join('\n');

    isScanning = true;
    $('#ot-seed-btn, #ot-scan-btn').prop('disabled', true);

    try {
        const rawResponse = await runQuietGeneration(quietPrompt, 600);
        console.log(`[${EXTENSION_NAME}] Raw Sync response:`, rawResponse);

        if (!rawResponse || !String(rawResponse).trim()) {
            toastr?.warning?.('Sync returned an empty response from the model.');
            return;
        }

        const parsed = extractJsonObject(rawResponse);
        if (!parsed || typeof parsed !== 'object') {
            toastr?.error?.('Sync response did not contain valid JSON. Check the browser console (F12) for the raw output.');
            return;
        }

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
                    status: String(item.status || settings.statusPresets[0] || 'worn').trim(),
                    notes: String(item.notes || '').trim(),
                    isAccessory: Boolean(item.isAccessory),
                }))
                .filter((item) => item.name.length > 0);
        }

        state.snapshots[msgIndex].swipes[swipeId] = cloneCharactersState(state.characters);
        await persistOutfitState();
        renderUI();
        toastr?.success?.(`Synced outfit for ${target.rawName}.`);
    } catch (err) {
        console.error(`[${EXTENSION_NAME}] Failed to parse outfit update:`, err);
        toastr?.error?.(`Sync failed: ${err.message || err}`);
    } finally {
        isScanning = false;
        $('#ot-seed-btn, #ot-scan-btn').prop('disabled', false);
    }
}

function extractJsonObject(text) {
    if (!text) return null;
    const cleaned = String(text)
        .replace(/```(?:json)?|```/gi, '')
        .trim();
    const firstBrace = cleaned.indexOf('{');
    const lastBrace = cleaned.lastIndexOf('}');
    if (firstBrace === -1 || lastBrace === -1 || lastBrace <= firstBrace) return null;

    const candidate = cleaned
        .slice(firstBrace, lastBrace + 1)
        .replace(/,\s*([}\]])/g, '$1');

    try {
        return JSON.parse(candidate);
    } catch {
        return null;
    }
}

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

/**
 * Renders the floating sidebar UI (tabs, status box, and item cards with status presets & accessory flags).
 */
function renderUI() {
    const settings = getSettings();
    const activeChars = getActiveCharacters();
    const tabsEl = $('#ot-character-tabs');
    const itemsEl = $('#ot-items-container');
    tabsEl.empty();
    itemsEl.empty();

    $('#ot-auto-scan').prop('checked', Boolean(settings.autoSyncAI));
    $('#ot-auto-scan-user').prop('checked', Boolean(settings.autoSyncUser));
    $('#ot-inject-prompt').prop('checked', Boolean(settings.injectPrompt));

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
    unclothedLabel.append(unclothedCheckbox, $('<span> Unclothed (keeps accessories)</span>'));
    toggleRow.append(unclothedLabel);

    const conditionInput = $('<input type="text" placeholder="Status / physical note (e.g., cut on shoulder, bandage)" />')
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

    const clothingListWrapper = $('<div style="display:flex; flex-direction:column; gap:6px;"></div>');

    if (currentEntry.items.length === 0) {
        clothingListWrapper.append('<small style="opacity:0.7;">No items tracked yet. Click "+ Add Item", "Seed", or "Sync".</small>');
    } else {
        const statusOptions = settings.statusPresets;

        currentEntry.items.forEach((item, idx) => {
            const isDimmed = Boolean(currentEntry.unclothed) && !item.isAccessory;
            const card = $('<div class="ot-item-card"></div>').toggleClass('ot-item-inactive', isDimmed);
            const topRow = $('<div class="ot-item-row"></div>');

            const nameInput = $('<input type="text" class="ot-name-input" placeholder="Item (e.g., Leather jacket)" />')
                .val(item.name)
                .on('input', (e) => {
                    item.name = e.target.value;
                    schedulePersistOutfitState();
                })
                .on('change', async (e) => {
                    item.name = e.target.value;
                    await persistOutfitState();
                });

            const isPresetValue = statusOptions.includes(item.status);
            const statusSelect = $('<select class="ot-status-select" title="Item status"></select>');
            for (const preset of statusOptions) {
                statusSelect.append($('<option></option>').val(preset).text(preset));
            }
            statusSelect.append($('<option></option>').val(CUSTOM_STATUS_VALUE).text('Custom...'));
            statusSelect.val(isPresetValue ? item.status : CUSTOM_STATUS_VALUE);

            const customStatusInput = $('<input type="text" class="ot-custom-status" placeholder="Custom status..." />')
                .val(isPresetValue ? '' : item.status)
                .toggle(!isPresetValue)
                .on('input', (e) => {
                    item.status = e.target.value;
                    schedulePersistOutfitState();
                })
                .on('change', async (e) => {
                    item.status = e.target.value;
                    await persistOutfitState();
                });

            statusSelect.on('change', async (e) => {
                const chosen = e.target.value;
                if (chosen === CUSTOM_STATUS_VALUE) {
                    customStatusInput.show().focus();
                    if (statusOptions.includes(item.status)) {
                        item.status = '';
                    }
                } else {
                    customStatusInput.hide();
                    item.status = chosen;
                    await persistOutfitState();
                }
            });

            const accBtn = $('<button class="menu_button ot-acc-btn" title="Accessory (stays active when Unclothed is checked)"><i class="fa-solid fa-glasses"></i></button>')
                .toggleClass('active', Boolean(item.isAccessory))
                .on('click', async () => {
                    item.isAccessory = !item.isAccessory;
                    await persistOutfitState();
                    renderUI();
                });

            const delBtn = $('<button class="menu_button" title="Remove item"><i class="fa-solid fa-trash"></i></button>')
                .on('click', async () => {
                    currentEntry.items.splice(idx, 1);
                    await persistOutfitState();
                    renderUI();
                });

            const notesInput = $('<input type="text" class="ot-notes" placeholder="Notes (e.g., unbuttoned, frayed hem)" />')
                .val(item.notes)
                .on('input', (e) => {
                    item.notes = e.target.value;
                    schedulePersistOutfitState();
                })
                .on('change', async (e) => {
                    item.notes = e.target.value;
                    await persistOutfitState();
                });

            topRow.append(nameInput, statusSelect, accBtn, delBtn);
            card.append(topRow, customStatusInput, notesInput);
            clothingListWrapper.append(card);
        });
    }

    itemsEl.append(clothingListWrapper);
}

/**
 * Renders the Extensions menu settings drawer, status list editor, and Character Outfit Presets sub-drawer.
 */
function renderSettingsDrawer() {
    const settings = getSettings();

    $('#ot-set-position').val(String(settings.injectionPosition));
    $('#ot-set-depth').val(settings.injectionDepth);
    $('#ot-set-role').val(String(settings.injectionRole));
    $('#ot-set-header').val(settings.promptHeader);
    $('#ot-set-unclothed').val(settings.unclothedText);
    $('#ot-set-status-prefix').val(settings.statusPrefix);

    const chipContainer = $('#ot-status-chips');
    chipContainer.empty();
    settings.statusPresets.forEach((statusVal, idx) => {
        const chip = $('<span class="ot-status-chip"></span>');
        chip.append($('<span></span>').text(statusVal));
        if (settings.statusPresets.length > 1) {
            const removeBtn = $('<button type="button" title="Remove status">&times;</button>').on('click', () => {
                settings.statusPresets.splice(idx, 1);
                saveSettings();
                renderSettingsDrawer();
                renderUI();
            });
            chip.append(removeBtn);
        }
        chipContainer.append(chip);
    });

    const activeChars = getActiveCharacters();
    const charSelect = $('#ot-preset-char-select');
    charSelect.empty();

    if (activeChars.length === 0) {
        charSelect.append('<option value="">Open a chat to configure presets</option>');
        $('#ot-preset-list').empty();
        return;
    }

    for (const c of activeChars) {
        charSelect.append($('<option></option>').val(c.key).text(c.name));
    }

    if (!selectedPresetCharKey || !activeChars.some((c) => c.key === selectedPresetCharKey)) {
        selectedPresetCharKey = activeChars[0].key;
    }
    charSelect.val(selectedPresetCharKey);

    renderCharacterPresetList();
}

function renderCharacterPresetList() {
    const settings = getSettings();
    const listEl = $('#ot-preset-list');
    listEl.empty();

    if (!selectedPresetCharKey) return;
    if (!settings.characterPresets[selectedPresetCharKey]) {
        settings.characterPresets[selectedPresetCharKey] = { defaultPresetId: null, presets: [] };
    }

    const bucket = settings.characterPresets[selectedPresetCharKey];
    if (bucket.presets.length === 0) {
        listEl.append('<small style="opacity:0.7;">No saved presets for this character yet.</small>');
        return;
    }

    bucket.presets.forEach((preset, idx) => {
        const isDefault = bucket.defaultPresetId === preset.id;
        const row = $('<div class="ot-preset-row"></div>');
        const label = $('<span></span>').html(
            `${isDefault ? '<i class="fa-solid fa-star" style="color:#f0b429;" title="Default for new chats"></i> ' : ''}<b>${$('<div>').text(preset.name).html()}</b> <small style="opacity:0.75;">(${preset.items.length} items)</small>`,
        );

        const actions = $('<div class="ot-preset-actions"></div>');

        const defaultBtn = $('<button class="menu_button" title="Set / unset as Default for new chats"><i class="fa-solid fa-star"></i></button>')
            .css('opacity', isDefault ? '1' : '0.45')
            .on('click', () => {
                bucket.defaultPresetId = isDefault ? null : preset.id;
                saveSettings();
                renderCharacterPresetList();
            });

        const applyBtn = $('<button class="menu_button" title="Apply preset to current chat">Load</button>')
            .on('click', async () => {
                const activeChars = getActiveCharacters();
                const target = activeChars.find((c) => c.key === selectedPresetCharKey);
                if (!target) return;
                const entry = ensureCharacterEntry(target.key, target.name);
                entry.items = preset.items.map((item) => ({
                    id: crypto.randomUUID(),
                    name: item.name,
                    status: item.status,
                    notes: item.notes,
                    isAccessory: Boolean(item.isAccessory),
                }));
                if (entry.items.some((i) => !i.isAccessory)) {
                    entry.unclothed = false;
                }
                selectedCharKey = target.key;
                await persistOutfitState();
                renderUI();
                toastr?.success?.(`Loaded preset "${preset.name}".`);
            });

        const delBtn = $('<button class="menu_button" title="Delete preset"><i class="fa-solid fa-trash"></i></button>')
            .on('click', () => {
                if (bucket.defaultPresetId === preset.id) {
                    bucket.defaultPresetId = null;
                }
                bucket.presets.splice(idx, 1);
                saveSettings();
                renderCharacterPresetList();
            });

        actions.append(defaultBtn, applyBtn, delBtn);
        row.append(label, actions);
        listEl.append(row);
    });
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
        <label class="checkbox_label" style="margin:0;">
            <input type="checkbox" id="ot-auto-scan" checked />
            <span>Auto-sync AI</span>
        </label>
        <label class="checkbox_label" style="margin:0;">
            <input type="checkbox" id="ot-auto-scan-user" />
            <span>Auto-sync user</span>
        </label>
        <label class="checkbox_label" style="margin:0;">
            <input type="checkbox" id="ot-inject-prompt" checked />
            <span>Inject</span>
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

const SETTINGS_DRAWER_HTML = `
<div id="outfit-tracker-drawer-settings" class="inline-drawer">
    <div class="inline-drawer-toggle inline-drawer-header">
        <b>Outfit Tracker</b>
        <div class="inline-drawer-icon fa-solid fa-circle-chevron-down down"></div>
    </div>
    <div class="inline-drawer-content">
        <button id="ot-show-sidebar-btn" class="menu_button" style="width: 100%; white-space: normal;">
            Show / Hide Floating Sidebar
        </button>

        <div class="ot-settings-section">
            <hr />
            <b>Prompt Injection Settings</b>
            <div class="ot-settings-grid">
                <div class="ot-settings-field">
                    <label for="ot-set-position">Position</label>
                    <select id="ot-set-position" class="text_pole">
                        <option value="1">In-chat @ Depth</option>
                        <option value="2">Before Main Prompt</option>
                        <option value="0">After Main Prompt</option>
                    </select>
                </div>
                <div class="ot-settings-field">
                    <label for="ot-set-depth">In-chat Depth</label>
                    <input id="ot-set-depth" type="number" min="0" max="999" class="text_pole" />
                </div>
            </div>
            <div class="ot-settings-field">
                <label for="ot-set-role">Injection Role</label>
                <select id="ot-set-role" class="text_pole">
                    <option value="0">System</option>
                    <option value="1">User</option>
                    <option value="2">Assistant</option>
                </select>
            </div>
            <div class="ot-settings-field">
                <label for="ot-set-header">Injected Block Header</label>
                <input id="ot-set-header" type="text" class="text_pole" placeholder="[Current Outfits & Status]" />
            </div>
            <div class="ot-settings-field">
                <label for="ot-set-unclothed">Unclothed Toggle Text</label>
                <input id="ot-set-unclothed" type="text" class="text_pole" placeholder="[unclothed / no clothing]" />
            </div>
            <div class="ot-settings-field">
                <label for="ot-set-status-prefix">Physical Status Prefix</label>
                <input id="ot-set-status-prefix" type="text" class="text_pole" placeholder="Status:" />
            </div>
        </div>

        <div class="ot-settings-section">
            <hr />
            <b>Item Status Presets</b>
            <div id="ot-status-chips" class="ot-status-chip-list"></div>
            <div style="display:flex; gap:4px;">
                <input id="ot-new-status-input" type="text" class="text_pole" placeholder="Add status (e.g., torn, soaked)" />
                <button id="ot-add-status-btn" class="menu_button" style="white-space:nowrap;">Add</button>
            </div>
        </div>

        <div class="ot-settings-section">
            <hr />
            <div class="inline-drawer">
                <div class="inline-drawer-toggle inline-drawer-header">
                    <b>Character Outfit Presets</b>
                    <div class="inline-drawer-icon fa-solid fa-circle-chevron-down down"></div>
                </div>
                <div class="inline-drawer-content" style="display:flex; flex-direction:column; gap:6px; padding-top:6px;">
                    <select id="ot-preset-char-select" class="text_pole"></select>
                    <div style="display:flex; gap:4px;">
                        <input id="ot-new-preset-name" type="text" class="text_pole" placeholder="Preset name (e.g., Casual, Armor)" />
                        <button id="ot-save-preset-btn" class="menu_button" style="white-space:nowrap;" title="Save this character's current chat items as a preset">
                            Save
                        </button>
                    </div>
                    <div id="ot-preset-list" style="display:flex; flex-direction:column; gap:4px;"></div>
                </div>
            </div>
        </div>
    </div>
</div>
`;

jQuery(async () => {
    const context = SillyTavern.getContext();
    const settings = getSettings();

    $('#outfit-tracker-sidebar').remove();
    $('body').append(SIDEBAR_HTML);
    if (settings.sidebarCollapsed) {
        $('#outfit-tracker-sidebar').addClass('collapsed');
    }

    $('#outfit-tracker-drawer-settings').remove();
    $('#extensions_settings').append(SETTINGS_DRAWER_HTML);

    const toggleSidebar = () => {
        const panel = $('#outfit-tracker-sidebar');
        panel.toggleClass('collapsed');
        settings.sidebarCollapsed = panel.hasClass('collapsed');
        saveSettings();
    };

    $('#ot-show-sidebar-btn').on('click', toggleSidebar);
    $('#ot-toggle-btn').on('click', toggleSidebar);

    $('#ot-seed-btn').on('click', () => seedOutfitFromDescription());
    $('#ot-scan-btn').on('click', () => scanLatestMessageForChanges(false));

    $('#ot-auto-scan').on('change', (e) => {
        settings.autoSyncAI = e.target.checked;
        saveSettings();
    });

    $('#ot-auto-scan-user').on('change', (e) => {
        settings.autoSyncUser = e.target.checked;
        saveSettings();
    });

    $('#ot-inject-prompt').on('change', (e) => {
        settings.injectPrompt = e.target.checked;
        saveSettings();
        updatePromptInjection();
    });

    $('#ot-set-position').on('change', (e) => {
        settings.injectionPosition = Number(e.target.value);
        saveSettings();
        updatePromptInjection();
    });

    $('#ot-set-depth').on('input change', (e) => {
        settings.injectionDepth = Math.max(0, Number(e.target.value) || 0);
        saveSettings();
        updatePromptInjection();
    });

    $('#ot-set-role').on('change', (e) => {
        settings.injectionRole = Number(e.target.value);
        saveSettings();
        updatePromptInjection();
    });

    $('#ot-set-header').on('input change', (e) => {
        settings.promptHeader = e.target.value;
        saveSettings();
        updatePromptInjection();
    });

    $('#ot-set-unclothed').on('input change', (e) => {
        settings.unclothedText = e.target.value;
        saveSettings();
        updatePromptInjection();
    });

    $('#ot-set-status-prefix').on('input change', (e) => {
        settings.statusPrefix = e.target.value;
        saveSettings();
        updatePromptInjection();
    });

    $('#ot-add-status-btn').on('click', () => {
        const input = $('#ot-new-status-input');
        const val = input.val().trim();
        if (!val) return;
        if (!settings.statusPresets.includes(val)) {
            settings.statusPresets.push(val);
            saveSettings();
            renderSettingsDrawer();
            renderUI();
        }
        input.val('');
    });

    $('#ot-preset-char-select').on('change', (e) => {
        selectedPresetCharKey = e.target.value;
        renderCharacterPresetList();
    });

    $('#ot-save-preset-btn').on('click', () => {
        if (!selectedPresetCharKey) return;
        const nameInput = $('#ot-new-preset-name');
        const presetName = nameInput.val().trim();
        if (!presetName) {
            toastr?.warning?.('Enter a name for the outfit preset first.');
            return;
        }

        const activeChars = getActiveCharacters();
        const target = activeChars.find((c) => c.key === selectedPresetCharKey);
        if (!target) return;

        const entry = ensureCharacterEntry(target.key, target.name);
        if (!settings.characterPresets[selectedPresetCharKey]) {
            settings.characterPresets[selectedPresetCharKey] = { defaultPresetId: null, presets: [] };
        }

        const bucket = settings.characterPresets[selectedPresetCharKey];
        const clonedItems = entry.items.map((item) => ({
            name: item.name,
            status: item.status,
            notes: item.notes,
            isAccessory: Boolean(item.isAccessory),
        }));

        const existing = bucket.presets.find((p) => p.name.toLowerCase() === presetName.toLowerCase());
        if (existing) {
            existing.items = clonedItems;
        } else {
            bucket.presets.push({
                id: crypto.randomUUID(),
                name: presetName,
                items: clonedItems,
            });
        }

        saveSettings();
        nameInput.val('');
        renderCharacterPresetList();
        toastr?.success?.(`Saved preset "${presetName}" for ${target.rawName}.`);
    });

    $('#ot-add-item-btn').on('click', async () => {
        if (!selectedCharKey) return;
        const entry = getOutfitState().characters[selectedCharKey];
        entry.items.push({
            id: crypto.randomUUID(),
            name: 'New item',
            status: settings.statusPresets[0] || 'worn',
            notes: '',
            isAccessory: false,
        });
        await persistOutfitState();
        renderUI();
    });

    context.eventSource.on(context.event_types.CHAT_CHANGED, async () => {
        selectedCharKey = null;
        selectedPresetCharKey = null;
        applySavedPanelPosition();
        renderUI();
        renderSettingsDrawer();
        await persistOutfitState();
    });

    if (context.event_types.CHAT_LOADED) {
        context.eventSource.on(context.event_types.CHAT_LOADED, () => {
            renderUI();
            renderSettingsDrawer();
            updatePromptInjection();
        });
    }

    context.eventSource.on(context.event_types.CHARACTER_MESSAGE_RENDERED, async () => {
        if (getSettings().autoSyncAI) {
            await scanLatestMessageForChanges(false);
        }
    });

    if (context.event_types.USER_MESSAGE_RENDERED) {
        context.eventSource.on(context.event_types.USER_MESSAGE_RENDERED, async () => {
            if (getSettings().autoSyncUser) {
                await scanLatestMessageForChanges(false);
            }
        });
    }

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
    renderSettingsDrawer();
    updatePromptInjection();
    console.log(`[${EXTENSION_NAME}] Loaded successfully.`);
    // Inside outfit-tracker/index.js, near the end of jQuery(async () => { ... });
    window.outfitTrackerAPI = {
      getState: () => {
        const ctx = SillyTavern.getContext();
        return ctx.chatMetadata?.['outfit_tracker_v1']?.characters || null;
      },
    
      _findCharacter: (charName) => {
        const ctx = SillyTavern.getContext();
        const chars = ctx.chatMetadata?.['outfit_tracker_v1']?.characters;
        if (!chars) return null;
    
        const target = String(charName || '').trim().toLowerCase();
        // Exact key match (e.g., "Ioka.png" or "__user__")
        if (chars[charName]) return chars[charName];
        // Display name match (e.g., "Ioka" -> chars['Ioka.png'])
        return Object.values(chars).find(
          c => c?.name && c.name.trim().toLowerCase() === target
        ) || null;
      },
    
      updateItem: async (charName, itemName, updates) => {
        const ctx = SillyTavern.getContext();
        const charObj = window.outfitTrackerAPI._findCharacter(charName);
        if (!charObj?.items) return false;
    
        const target = String(itemName || '').trim().toLowerCase();
        const item =
          charObj.items.find(i => i?.name?.trim().toLowerCase() === target) ||
          charObj.items.find(i => i?.name?.trim().toLowerCase().includes(target));
        if (!item) return false;
    
        Object.assign(item, updates);
    
        if (typeof saveMetadata === 'function') await saveMetadata();
        else ctx.saveMetadataDebounced?.();
    
        if (typeof renderSidebar === 'function') renderSidebar();
        return true;
      },
    
      removeItem: async (charName, itemName) => {
        const ctx = SillyTavern.getContext();
        const charObj = window.outfitTrackerAPI._findCharacter(charName);
        if (!charObj?.items) return false;
    
        const target = String(itemName || '').trim().toLowerCase();
        const before = charObj.items.length;
        charObj.items = charObj.items.filter(
          i => i?.name?.trim().toLowerCase() !== target
        );
        if (charObj.items.length === before) return false;
    
        if (typeof saveMetadata === 'function') await saveMetadata();
        else ctx.saveMetadataDebounced?.();
    
        if (typeof renderSidebar === 'function') renderSidebar();
        return true;
      },
    };
});
