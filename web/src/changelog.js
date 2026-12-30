// "What's new" shown once after an update reaches the app (newest first). Add an entry with each change users will notice.
// id must be unique and only ever increase.
export const CHANGELOG = [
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
  { version: '1.0', date: '2026', items: ['First public version.'] },
];
