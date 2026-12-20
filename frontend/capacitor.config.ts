import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: 'com.flockcorp.flock',
  appName: 'Flock',
  webDir: 'build',
  ios: {
    // Every screen scrolls inside its own container, so the web view itself must not bounce.
    scrollEnabled: false,
    // The launch screen's navy, which shows until the first paint.
    backgroundColor: '#0b1a2e',
    // A MapTiler key can be limited to one word in the User-Agent, and this is the iPhone app's. It
    // has no version number, so an update never locks an older build out of the map.
    appendUserAgent: 'FlockiOS',
  },
  plugins: {
    // 'DARK' means a dark background, so the clock is white over the launch screen and sign-in.
    // After that services/systemBars.js follows the theme.
    SystemBars: {
      style: 'DARK',
    },
    // The keyboard never resizes the web view, because each resize laid the whole screen out again.
    // A sheet with a field in it needs .kb-lift (index.css), or the keyboard covers it.
    Keyboard: {
      resize: 'none',
    },
    // Google only, so the other SDKs stay out of the app. `npx cap sync ios` applies it. Sign in with
    // Apple comes from its own plugin.
    SocialLogin: {
      providers: {
        google: true,
        facebook: false,
        apple: false,
        twitter: false,
      },
    },
  },
  experimental: {
    ios: {
      spm: {
        packageOptions: {
          // Without these two, SwiftPM sees firebase-ios-sdk twice and the build fails.
          '@capacitor-firebase/messaging': {
            symlink: true,
          },
          '@capacitor-firebase/app': {
            symlink: true,
          },
        },
      },
    },
  },
};

export default config;
