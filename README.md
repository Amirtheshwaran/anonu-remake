# AnonU

Campus discussion platform built with React Native (Expo) and Firebase, supporting both pseudonymous and identified posts within a university community.

## Architecture and identity model

AnonU separates **public display identity** from **backend account identity**:

```mermaid
flowchart LR
  A["Expo / React Native client<br/>(auth, feed, compose, thread)"] --> B["Firebase Auth<br/>(.edu email verification)"]
  A --> C["Cloud Functions<br/>(createPost, createComment, moderation, blocking)"]
  C --> D["Firestore public collections<br/>posts, comments, profiles"]
  C --> E["Firestore private mappings<br/>postAuthors, commentAuthors, users"]
```

- **Public vs. identified posting:** Posts and comments can be submitted with a per-thread pseudonym (derived server-side with `HMAC-SHA256(uid + ":" + postId, salt)`) or linked to the user's public `profiles/{uid}` record.
- **Backend identity management:** AnonU is **pseudonymous, not zero-knowledge or untraceable**. Firebase Authentication tracks user UIDs, `.edu` email addresses, and verification status, and private Firestore collections (`postAuthors`, `commentAuthors`) retain UID-to-content mappings for ownership, moderation, and blocking.
- **Data storage:** `users/{uid}` holds private account metadata, `profiles/{uid}` holds public profile fields, and `posts/{id}` / `comments/{id}` hold published content without exposing `authorUid` fields on text posts.
- **Ranking and TTL:** `onVoteWrite` and `recomputeActiveHotScores` compute `(upvotes - downvotes) / ((ageHours + 2) ^ 1.5)` (exponent `1.5`, implemented in `functions/src/utils/decay.ts`). `cleanupExpiredPosts` soft-hides expired posts (`isHidden: true`, `expiredAt`) rather than hard-deleting Firestore documents.
- **Automated screening:** Server-side checks in `functions/src/utils/moderation.ts` use static regex and keyword lists (not ML classification) for PII patterns, crisis-support triggers, and flagged terms.
- **Offline behavior:** Firestore offline persistence caches reads; `useOutboxStore` currently keeps queued drafts in memory only (not persisted across app restarts via AsyncStorage).

## Tech stack

- **Mobile app:** Expo SDK 52 (`~52.0.28`), React Native `0.76.6`, Expo Router `~4.0.16`, TypeScript `^5.3.3`
- **State and data:** TanStack Query `^5.62.8`, Zustand `^5.0.3`, `@shopify/flash-list` `1.7.3`
- **Backend:** `@react-native-firebase/*` `^21.8.0`, Firebase Auth, Cloud Firestore, Cloud Storage, Cloud Functions (mostly 2nd Gen; `onUserCreate.ts` uses 1st Gen `firebase-functions/v1/auth`)
- **Testing:** Node/Jest-style unit tests under `tests/unit/` and `@firebase/rules-unit-testing` under `tests/rules/`

## Project structure

```text
anonu-remake/
├── app/                         # Expo Router screens
│   ├── (tabs)/                  # Feed, alerts, profile tabs
│   ├── _layout.tsx              # Root layout, QueryClient, auth listener
│   ├── admin.tsx                # Moderator queue screen
│   ├── auth.tsx                 # Sign-in, sign-up, password reset
│   ├── compose.tsx              # Post composer (pseudonymous/identified, polls, images, TTL)
│   ├── onboarding.tsx           # Rules agreement & onboarding
│   ├── post/[id].tsx            # Nested comment thread view
│   ├── search.tsx               # Tag and keyword search
│   └── settings.tsx             # Account settings and deletion
├── src/
│   ├── components/              # UI components (cards, buttons, VoteBar, PollWidget, ImageGrid, MoodBar, BrutalistSkeleton)
│   ├── constants/               # theme.ts, config.ts, campuses.ts, channels.ts
│   ├── hooks/                   # useFeed, usePost, useMood, useNotifications, useSearch, useBlockedPosts, useTheme
│   ├── services/                # firebase.ts, authService.ts, postService.ts, pseudonymService.ts
│   ├── stores/                  # useAuthStore, useUIStore, useOutboxStore, useThemeStore
│   ├── types/                   # post.ts, user.ts
│   └── utils/                   # haptics.ts
├── functions/src/
│   ├── callable/                # createPost, createComment, votePoll, rsvpEvent, blockAuthor, resolveReport, submitAppeal, deleteAccount, etc.
│   ├── triggers/                # onVoteWrite, onUserCreate
│   ├── scheduled/               # cleanupExpiredPosts, recomputeActiveHotScores
│   └── utils/                   # pseudonym.ts, moderation.ts, decay.ts, rateLimit.ts, campus.ts
├── scripts/                     # seed-emulator.ts, migrate-author-uids.ts
├── tests/
│   ├── rules/                   # firestore.rules.test.ts
│   └── unit/                    # campus, feedQuality, moderation, polishAccessibility, studentFeatures
├── firestore.rules
├── storage.rules
├── firestore.indexes.json
├── firebase.json
└── app.json
```

## Local development and emulator setup

### Prerequisites

- Node.js 20 or 22 LTS
- Firebase CLI (`npm install -g firebase-tools`)
- Java runtime (required by the local Firestore/Storage emulators)
- Android Studio / Xcode for native `@react-native-firebase` development builds (Expo Go does not include native RNFB modules)

### Install dependencies

```bash
npm install

cd functions
npm install
npm run build
cd ..
```

### Run emulators, tests, and type checks

```bash
# Type check app source
npm run typecheck

# Unit tests (50 tests across 5 suites)
npm run test:unit

# Start local Firebase emulators (Auth, Firestore, Functions, Storage, UI)
npx firebase emulators:start

# In a second terminal, run Firestore security rules tests (expects emulator on 127.0.0.1:8080)
npm run test:rules
```

To point the mobile app at the local emulators, set `EXPO_PUBLIC_USE_EMULATOR=true`. Set `PSEUDONYM_SALT` in the Cloud Functions environment before deploying or testing non-default HMAC derivation. When running `npm run seed:emulator`, export `FIRESTORE_EMULATOR_HOST=127.0.0.1:8080` (note that `scripts/seed-emulator.ts` currently seeds an older unsplit document schema).

### Launch native dev builds

```bash
npx expo run:android
npx expo run:ios
```

## Known limitations and security issues (on `main`)

The items below reflect the current state of `main` and should be resolved before any real campus deployment:

- **Security rule privilege escalation:** `firestore.rules` permits `allow read, write: if isOwner(userId)` on `users/{uid}`, allowing clients to modify `isModerator`, `isBanned`, `timeoutUntil`, `strikeCount`, and `rulesAcceptedAt`. Combined with `resolveReport.ts` falling back to `userDoc.data()?.isModerator`, a user could self-grant moderator access.
- **UID exposure in image uploads:** `app/compose.tsx` uploads images to `uploads/${user.uid}/${filename}` and stores that URL directly on the post without moving it to `postImages/${postId}/`. This leaks the author's UID in the Storage URL and leaves expired images untouched by `cleanupExpiredPosts.ts`. If `ImageManipulator` throws, `app/compose.tsx` falls back to uploading the raw asset without stripping EXIF metadata.
- **UID exposure in author blocking:** `blockAuthor.ts` writes `/users/{blockerUid}/blockedAuthors/{targetAuthorUid}`, and `firestore.rules` grants the blocker read access to that subcollection, exposing the target author's UID. Blocking also snapshots only existing posts (not future posts), and `app/post/[id].tsx` does not filter comments by blocked posts.
- **Hardcoded HMAC salt fallback:** `functions/src/utils/pseudonym.ts` falls back to a default salt committed in source if `process.env.PSEUDONYM_SALT` is unset.
- **Incomplete rule scoping:** Read rules generally check `isSignedIn()` without `campusId` or `email_verified` enforcement; `posts/{postId}/votes/{userId}` is readable by any signed-in user; `pollVotes` and `rsvps` permit direct client writes alongside callables; `reports` lacks strict schema/campus validation.
- **Callable authorization gaps:** `repostPost.ts`, `rsvpEvent.ts`, and `submitAppeal.ts` omit subsets of `campusId` / `isBanned` / `email_verified` / ownership checks; `setModeratorClaim.ts` lets any moderator promote another; `recomputeHotScores.ts` is exposed to any authenticated user; `test-campus` (`test.edu`, `example.com`) is present in the campus allowlist.
- **Incomplete account deletion:** `deleteAccount.ts` removes `users/{uid}` and the Auth account, leaving `profiles/{uid}`, `postAuthors`, `commentAuthors`, `notifications`, `reports`, `appeals`, `users/{uid}/strikes`, and Storage files behind.
- **UI/config bugs:** `app/settings.tsx` redirects to `/login` after deletion (the auth screen is `/auth`); `useTheme()` is wired only inside `app/settings.tsx` while `app.json` locks `userInterfaceStyle` to `light`; `package-lock.json` is listed in `.gitignore`.
- **Tracked client config:** `google-services.json` is committed in the repo with Android package `com.example.anonu` (mismatching `app.json` iOS bundle ID `com.amirthesh.anonu`).
- **Missing rules coverage:** `tests/rules/firestore.rules.test.ts` checks a `moderator` token claim rather than `isModerator`, and does not test `users/{uid}` escalation or `storage.rules`.
- **Open branch note:** Remote PR `#7` (`feature/phase-6-quality-release-metrics`) contains additional work not present on `main`.

## License

No `LICENSE` file is currently committed in this repository. All rights remain with the author unless a license is added.
