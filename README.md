# ✨ Gemini Prompt Counter (Hydrogen & Automatyczny)

A lightweight extension for **Chromium-based browsers** (Google Chrome, Microsoft Edge, Brave, Opera) that automatically counts prompts sent in **Google Gemini** (`gemini.google.com`) split by model category and tracks reset countdowns for usage windows.

> **Note:** The extension counts messages locally in your browser. Google does not provide a public API to fetch exact remaining prompt quotas in consumer AI plans, so all window and daily limits in the extension can be freely customized to match your plan and observations.

## 🚀 Key Features

* **Automatic Active Model Detection:**
  * 🔵 **Hydrogen** — tracks prompts sent using *Pro*, *Thinking*, and *Deep Research* modes.
  * 🟢 **Automatyczny / Fast** — tracks prompts sent using lightweight and fast model variants (*Automatyczny*, *Fast*).
* **Two Independent Limit Tiers & Live Timers (`HH:MM:SS`):**
  * **Rolling Window (e.g., 5h):** starts automatically upon sending the first prompt in a given category and resets the counter once the window expires.
  * **Daily Limit:** counts down to midnight (`00:00`) local time and automatically resets daily usage.
* **Browser Toolbar Icon + Popup Window:**
  * Dynamic badge on the extension icon displaying current window usage colored according to the active model.
  * View both counters, timers, and perform quick adjustments (`-1`, `+1`, `Reset window`) from any browser tab.
* **Floating Widget on Gemini:**
  * Isolated via **Shadow DOM** (zero style conflicts with Google's UI), collapsible into a compact pill (`—`).
* **Full Sync & Privacy:**
  * All data is stored exclusively locally in `chrome.storage.local` — the extension never sends any data to external servers.

## 📁 Project Structure

```text
gemini-prompt-counter/
├── manifest.json       # Extension configuration (Manifest V3)
├── background.js       # Service Worker updating the toolbar icon badge
├── content.js          # Script detecting prompts, active model, and rendering the Gemini widget
├── popup.html          # Browser toolbar popup interface
├── popup.js            # Popup logic and limit settings editor
├── icons/              # Extension icons (16px, 32px, 48px, 128px)
│   ├── icon16.png
│   ├── icon32.png
│   ├── icon48.png
│   └── icon128.png
└── README.md           # Project documentation
```

## 🛠️ Installation (Developer Mode)

1. Clone the repository or download and extract the ZIP archive to a folder on your drive:
   ```bash
   git clone https://github.com/harotti/gemini-prompt-counter.git
   ```
2. Open your browser (Chrome / Edge / Brave) and navigate to:
   ```text
   chrome://extensions
   ```
3. Toggle **Developer mode** on in the top-right corner.
4. Click **Load unpacked** and select the folder containing the extension files.
5. Click the puzzle piece icon (**Extensions**) in the browser toolbar and pin **Gemini Prompt Counter** (`📌`) for quick access.

## ⚙️ Configuring Limits

Click the gear icon (**`⚙`**) in the toolbar popup or inside the floating widget on Gemini to customize:
* **Rolling window duration** (in hours, default `5h`) separately for **Hydrogen** and **Automatyczny**,
* **Window prompt limit** (default `50` for Pro and `200` for Automatyczny),
* **Daily limit** reset every day at midnight (`00:00`).

## 🔒 Privacy & Permissions

The extension requests only the minimum permissions required to function:
* `storage` — saves counters, timers, and settings in local browser storage (`chrome.storage.local`),
* `host_permissions: ["https://gemini.google.com/*"]` — detects sent messages and the active model strictly on the Google Gemini website.

No prompt contents, AI responses, or account details are ever collected or transmitted outside your device.

## 📄 License

This project is licensed under the **MIT License** — feel free to modify and adapt it to your own needs.