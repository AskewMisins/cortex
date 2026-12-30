// "What's new" shown once after an update reaches the app (newest first). Add an entry with each change users will notice.
// id must be unique and only ever increase.
export const CHANGELOG = [
  {
    id: 2,
    title: 'Cortex 1.1',
    items: [
      'Report a problem: at the bottom of Settings. You read the report first, then copy it. Nothing is sent by the app.',
      'Look for a new version: tap the version at the bottom of Settings to open the releases page on GitHub.',
      'The Cortex server keeps its data readable only by the user it runs as.',
      'Logins nobody used for a year end. Using Cortex keeps you logged in.',
    ],
  },
  {
    id: 1,
    title: 'Welcome to Cortex',
    items: [
      'Tap a song and it plays, followed by a radio of songs that fit.',
      'Like and dislike teach the radio, Your Mix and the suggestions.',
      'Settings has playback, downloads, themes and your servers.',
    ],
  },
];

// App (APK) versions, for the patch notes page. Newest first.
export const APP_VERSIONS = [
  { version: '1.1', date: '2026-12', items: ['Report a problem, and a link to look for new versions, at the bottom of Settings.', 'Crash details for the report (kept on the phone for 7 days).'] },
  { version: '1.0', date: '2026', items: ['First public version.'] },
];
