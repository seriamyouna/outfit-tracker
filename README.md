# Outfit Tracker (SillyTavern Extension)

Outfit Tracker is a floating, per-chat sidebar extension for **SillyTavern** that tracks clothing items, outfit changes, accessories, physical condition notes, and unclothed states for both AI characters and your active user Persona—then injects those states into the prompt so your replies stay consistent with the scene.

## Features

* **Character & Persona Tabs:** Tracks outfits separately for every active AI character (in both 1-on-1 and group chats) as well as your current **Persona**.
* **Draggable Floating Panel & Saved Settings:** Move the sidebar anywhere on screen by dragging its header bar. Panel coordinates and state snapshots are saved per chat, while your toggles, prompt settings, status presets, and character wardrobe presets are saved globally across sessions.
* **Initial Outfit Seeding (`Seed`):** Extracts starting clothing, armor, accessories, and notes from the selected character card or Persona description using a background quiet prompt.
* **Automatic & Manual Outfit Sync (`Sync`):** Scans recent roleplay messages via a quiet prompt to update item statuses, notes, accessory flags, unclothed state, and non-clothing physical status notes. Includes separate toggles for **Auto-sync AI** and **Auto-sync user** messages in the main sidebar.
* **Per-Character Condition Notes & Unclothed Toggle:**
  * **Status / physical note:** Track temporary physical states like injuries, cuts, bandages, wet hair, or mud separately from clothing items.
  * **Unclothed (keeps accessories):** Mark a character or Persona as unclothed so your unclothed text is injected cleanly without inventing garments or wiping stored items—while keeping flagged accessories active.
* **Accessory Flag (`Glasses` icon):** Flag items like glasses, jewelry, hairbands, or watches as accessories so they remain active and visible in the prompt even when **Unclothed** is checked.
* **Customizable Item Status Presets + Custom Status:** Pick from a configurable status dropdown (`worn`, `adjusted`, `removed`, `damaged` by default) or choose **Custom...** on any item to enter a one-off status. Add or remove preset statuses anytime in the Extensions drawer.
* **Character Outfit Presets & Default Auto-Load:** Save named outfit presets per character or Persona inside the collapsible **Character Outfit Presets** sub-drawer, load them on demand, and star (`★`) a default preset so new chats with that character or Persona start with their recurring outfit automatically.
* **Swipe-Safe State Snapshots:** Saves outfit state snapshots by message and swipe ID so swiping or deleting a message rolls back changes from discarded swipes instead of leaving stale items behind.
* **Configurable Prompt Injection:** Toggle **Inject** on or off in the sidebar, and customize **Position** (`In-chat @ Depth`, `Before Main Prompt`, `After Main Prompt`), **In-chat Depth**, **Injection Role** (`System`, `User`, `Assistant`), **Injected Block Header**, **Unclothed Toggle Text**, and **Physical Status Prefix** in the Extensions drawer.

## Installation

1. Open **SillyTavern** and go to **Extensions** (top bar) -> **Install extension**.
2. Paste the repository URL:
   ```text
   https://github.com/seriamyouna/outfit-tracker
