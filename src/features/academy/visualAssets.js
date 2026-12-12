// The Academy visual asset library. Lesson blocks, diagrams and quiz choices refer to these keys,
// and the portal draws each one from an icon set that is bundled with the app. Nothing is downloaded
// at view time. A tutor may also add a private picture for a key (see guidedLearning.js); those pictures
// are stored privately and shown only to signed-in Academy members, never bundled with the public site.
//
// source: 'brand' entries are the company's own published mark (Simple Icons collection) shown in a
// neutral tile to identify the product being taught. 'symbol' entries are Academy instructional
// symbols for features whose official app artwork is not licensed for redistribution.
const brand = 'Brand mark from the Simple Icons collection. Used only to identify the product being taught.';
const symbol = 'MSPixelPulse Academy instructional symbol. Not the official app artwork.';

const entries = [
  // Apple devices and system features
  ['mac', 'Mac', 'MacBook', 'macOS', 'device', symbol],
  ['iphone', 'iPhone', 'iPhone', 'iOS', 'device', symbol],
  ['iphone-mirroring', 'iPhone Mirroring', 'iPhone Mirroring', 'macOS', 'apple', symbol],
  ['ipad', 'iPad', 'iPad', 'iPadOS', 'device', symbol],
  ['apple', 'Apple', 'Apple', 'Apple', 'brand', brand],
  ['finder', 'Finder', 'Finder', 'macOS', 'apple', symbol],
  ['airdrop', 'AirDrop', 'AirDrop', 'Apple', 'apple', symbol],
  ['bluetooth', 'Bluetooth', 'Bluetooth', 'All devices', 'system', brand],
  ['wifi', 'Wi-Fi', 'Wi-Fi', 'All devices', 'system', symbol],
  ['safari', 'Safari', 'Safari', 'Apple', 'apple', brand],
  ['photos', 'Photos', 'Photos', 'Apple', 'apple', symbol],
  ['files', 'Files', 'Files', 'iOS', 'apple', symbol],
  ['icloud', 'iCloud', 'iCloud', 'Apple', 'apple', brand],
  ['settings', 'System Settings', 'System Settings', 'Apple', 'apple', symbol],
  ['calendar', 'Calendar', 'Calendar', 'Apple', 'apple', symbol],
  ['reminders', 'Reminders', 'Reminders', 'Apple', 'apple', symbol],
  ['notes', 'Notes', 'Notes', 'Apple', 'apple', symbol],
  ['mail', 'Mail', 'Mail', 'Apple', 'apple', symbol],
  ['facetime', 'FaceTime', 'FaceTime', 'Apple', 'apple', symbol],
  ['messages', 'Messages', 'Messages', 'Apple', 'apple', brand],
  ['share', 'Share', 'Share button', 'Apple', 'system', symbol],
  ['downloads', 'Downloads', 'Downloads folder', 'macOS', 'system', symbol],
  ['screenshot', 'Screenshot', 'Screenshot controls', 'Apple', 'system', symbol],
  ['camera', 'Camera', 'Camera', 'Apple', 'apple', symbol],
  ['maps', 'Maps', 'Maps', 'Apple', 'apple', symbol],
  ['passwords', 'Passwords', 'Passwords', 'Apple', 'apple', symbol],
  // Productivity and communication
  ['google-drive', 'Google Drive', 'Google Drive', 'Web and mobile', 'productivity', brand],
  ['gmail', 'Gmail', 'Gmail', 'Web and mobile', 'productivity', brand],
  ['google-calendar', 'Google Calendar', 'Google Calendar', 'Web and mobile', 'productivity', brand],
  ['google-docs', 'Google Docs', 'Google Docs', 'Web and mobile', 'productivity', brand],
  ['google-sheets', 'Google Sheets', 'Google Sheets', 'Web and mobile', 'productivity', brand],
  ['google-maps', 'Google Maps', 'Google Maps', 'Web and mobile', 'productivity', brand],
  ['whatsapp', 'WhatsApp', 'WhatsApp', 'Web and mobile', 'communication', brand],
  ['zoom', 'Zoom', 'Zoom', 'Web and mobile', 'communication', brand],
  ['google-meet', 'Google Meet', 'Google Meet', 'Web and mobile', 'communication', brand],
  ['google-photos', 'Google Photos', 'Google Photos', 'Web and mobile', 'productivity', brand],
  ['google-slides', 'Google Slides', 'Google Slides', 'Web and mobile', 'productivity', brand],
  ['chrome', 'Chrome', 'Google Chrome', 'Web and desktop', 'productivity', brand],
  ['youtube', 'YouTube', 'YouTube', 'Web and mobile', 'communication', brand],
  ['canva', 'Canva', 'Canva', 'Web and mobile', 'productivity', brand],
  ['powerpoint', 'PowerPoint', 'Microsoft PowerPoint', 'Web and desktop', 'productivity', symbol],
  // Artificial intelligence
  ['chatgpt', 'ChatGPT', 'ChatGPT', 'Web and mobile', 'ai', brand],
  ['claude', 'Claude', 'Claude', 'Web and mobile', 'ai', brand],
  ['gemini', 'Gemini', 'Google Gemini', 'Web and mobile', 'ai', brand],
  ['notebooklm', 'NotebookLM', 'NotebookLM', 'Web', 'ai', symbol],
  // General teaching symbols
  ['folder', 'Folder', 'Folder', 'All devices', 'general', symbol],
  ['document', 'Document', 'Document', 'All devices', 'general', symbol],
  ['pdf', 'PDF', 'PDF document', 'All devices', 'general', symbol],
  ['scan', 'Scan', 'Document scanner', 'iOS', 'general', symbol],
  ['cloud', 'Cloud storage', 'Cloud storage', 'All devices', 'general', symbol],
  ['shield', 'Safety', 'Digital safety', 'All devices', 'general', symbol],
  ['lock', 'Password', 'Password or passcode', 'All devices', 'general', symbol],
  ['warning', 'Warning', 'Warning', 'All devices', 'general', symbol],
  ['email', 'Email', 'Email message', 'All devices', 'general', symbol],
  ['video-call', 'Video call', 'Video call', 'All devices', 'general', symbol],
  ['chat', 'Conversation', 'Conversation', 'All devices', 'general', symbol],
  ['prompt', 'AI prompt', 'AI prompt', 'All devices', 'general', symbol],
  ['spreadsheet', 'Spreadsheet', 'Spreadsheet', 'All devices', 'general', symbol],
  ['image', 'Picture', 'Picture', 'All devices', 'general', symbol],
  ['edit', 'Edit', 'Edit', 'All devices', 'general', symbol],
  ['search', 'Search', 'Search', 'All devices', 'general', symbol],
  ['globe', 'Website', 'Website', 'All devices', 'general', symbol],
  ['person', 'Person', 'Person', 'All devices', 'general', symbol],
  ['check', 'Done', 'Done', 'All devices', 'general', symbol],
  ['idea', 'Tip', 'Tip', 'All devices', 'general', symbol],
  ['location', 'Location', 'Location', 'All devices', 'general', symbol],
  ['keyboard', 'Keyboard', 'Keyboard', 'All devices', 'general', symbol],
];

export const visualAssets = Object.freeze(entries.map(([key, name, application, platform, category, usage]) => Object.freeze({
  key, name, application, platform, category, source: usage === brand ? 'brand' : 'symbol', usage, alt: name + ' icon',
})));

const keys = new Set(visualAssets.map(({ key }) => key));
export const visualAssetKeys = Object.freeze([...keys]);
export const isVisualAsset = (key) => typeof key === 'string' && keys.has(key);

// A compact reference for prompts: only keys, so model output can be validated against the library.
export const visualAssetPromptList = visualAssetKeys.join(', ');

// What the portal can actually produce today. A raster image provider is configured only when an
// approved provider key is present. Nothing here calls a provider or reports success on its behalf.
export function imageGenerationStatus() {
  const provider = process.env.ACADEMY_IMAGE_PROVIDER?.trim().toLowerCase() || '';
  const configured = Boolean(provider && process.env.ACADEMY_IMAGE_API_KEY?.trim());
  return {
    structured: true,
    raster: false,
    provider: configured ? provider : null,
    note: configured
      ? 'An image provider key is set, but no raster adapter has been verified for it. Studio keeps using structured visuals.'
      : 'Studio creates structured visuals (diagrams, step cards and icon grids). Photo-style image files need an approved image provider.',
  };
}
