# Outfit Tracker (SillyTavern Extension)

Outfit Tracker is a floating, per-chat sidebar extension for **SillyTavern** that tracks clothing items, outfit changes, physical condition notes, and unclothed states for both AI characters and your active user Persona—then injects those states into the prompt so your replies stay consistent with the scene.

## Features

* **Character & Persona Tabs:** Tracks outfits separately for every active AI character (in both 1-on-1 and group chats) as well as your current **Persona**.
* **Draggable Floating Panel:** Move the sidebar anywhere on screen by dragging its header bar. Its position is saved per chat, and you can show or hide it anytime from the **Outfit Tracker** drawer in the Extensions menu.
* **Initial Outfit Seeding (`Seed`):** Extracts starting clothing, armor, and accessories from the selected character card or Persona description using a background quiet prompt.
* **Automatic & Manual Outfit Sync (`Sync`):** Scans recent roleplay messages via a quiet prompt to update item statuses (`worn`, `adjusted`, `removed`), notes, and non-clothing physical status notes. Toggle **Auto-sync on AI reply** on or off anytime.
* **Per-Character Condition Notes & Unclothed Toggle:**
  * **Status / physical note:** Track temporary physical details like injuries, bandages, wet hair, or mud separately from clothing items.
  * **Unclothed (no clothing):** Mark a character or Persona as unclothed so `[unclothed / no clothing]` is injected cleanly without inventing garments or wiping stored items.
* **Swipe-Safe State Snapshots:** Saves outfit state snapshots by message and swipe ID so swiping or deleting a message rolls back changes from discarded swipes instead of leaving stale items behind.
* **Prompt Injection (`[Current Outfits & Status]`):** Injects a compact summary of active outfits and physical conditions into the chat prompt (can be toggled on or off with **Inject into prompt**).

## Installation

1. Open **SillyTavern** and go to **Extensions** (top bar) -> **Install extension**.
2. Paste the repository URL:
   ```text
   [https://github.com/seriamyouna/outfit-tracker](https://github.com/seriamyouna/outfit-tracker)
   
