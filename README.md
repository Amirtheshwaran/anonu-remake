# AnonU

An anonymous discussion app for college campuses. Students join with a `.edu` email, then post under a mask that changes in every thread, or under their own name.

[![CI](https://github.com/Amirtheshwaran/anonu-remake/actions/workflows/ci.yml/badge.svg)](https://github.com/Amirtheshwaran/anonu-remake/actions/workflows/ci.yml)

![Feed, thread and composer, shown with demo data](docs/screens.png)

Built with Expo, React Native, TypeScript and Firebase. It has ranked feeds, nested comments, polls, events with RSVPs, expiring posts and a moderator console.

## How it keeps people anonymous

```mermaid
flowchart LR
  A["App"] -->|"posts, comments, blocks"| B["Cloud Functions"]
  B --> C["Public posts and comments<br/>no account id on anonymous ones"]
  B --> D["Private author records<br/>clients cannot read others'"]
  A -->|"reads"| C
```

- **Masks.** A mask is an HMAC of the account and the thread, computed on the server. You keep one mask within a thread and get a new one in the next. Signed content never stores a mask, so replying under your name does not give away your anonymous comments.
- **Images.** Uploads start in a folder named after the account. The server republishes them under the post's id with fresh metadata.
- **Blocking.** You can block a post, a mask in one thread, or a public profile. Blocking never shows you which other anonymous posts share an author.
- **Moderation.** Posts are screened for personal information, threats and crisis language. Moderators act on content, and strikes land on the account behind it without showing who that is.
- **Deletion.** Deleting an account removes its posts, images and profile. Its comments become "[deleted]".

AnonU is pseudonymous, not untraceable: the server has to know who wrote what for bans to work.

## Run it

```bash
npm install && npm install --prefix functions
npm run typecheck && npm run test:unit
npm run test:emulators    # security rules and Cloud Functions, needs Java 21
```

To open the app against local emulators:

```bash
npm run build --prefix functions
npx firebase-tools@14.27.0 emulators:start
EXPO_PUBLIC_USE_EMULATOR=true npx expo run:android    # in a second terminal
```

Expo Go will not work, since it lacks the native Firebase modules.

Going to production has an order to it: see [docs/deploying.md](docs/deploying.md).

## Not done yet

- Dark mode only reaches the settings screen.
- Posts written offline are kept in memory, so closing the app loses them.

## Credits

The first version (2024 to 2025) was built with [Codeptor](https://github.com/Codeptor), whose commits are in this history. This is a 2026 rebuild.
