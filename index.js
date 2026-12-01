<div id="outfit-tracker-sidebar" class="outfit-tracker-drawer">
    <div class="outfit-tracker-header">
        <span><i class="fa-solid fa-shirt"></i> Outfit Tracker</span>
        <div class="outfit-tracker-controls">
            <button id="ot-scan-btn" class="menu_button" title="Scan last message for outfit changes">
                <i class="fa-solid fa-wand-magic-sparkles"></i> Sync
            </button>
            <button id="ot-toggle-btn" class="menu_button" title="Collapse/Expand">
                <i class="fa-solid fa-chevron-right"></i>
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
        <button id="ot-add-item-btn" class="menu_button">
            <i class="fa-solid fa-plus"></i> Add Item
        </button>
    </div>
</div>