# Deploying AnonU

Nothing here deploys on merge. Run these steps in order for a new or existing Firebase project.

1. **Set the mask secret.** Put `PSEUDONYM_SALT=<32 or more random characters>` in `functions/.env`, which git ignores. Functions refuse to create masks without it, and changing it later changes every mask.
2. **Create the first admin.** `setModeratorClaim` only accepts callers with an `isAdmin` claim, so set that one by hand with the Admin SDK: `admin.auth().setCustomUserClaims(uid, { isAdmin: true })`.
3. **Give moderators their claim.** Rules and functions check the `isModerator` auth claim. The old `isModerator` field on user documents no longer grants anything.
4. **Deploy indexes first, then rules, then functions.**

   ```bash
   firebase deploy --only firestore:indexes
   firebase deploy --only firestore:rules,storage
   firebase deploy --only functions
   ```

5. **Release the matching app build.** Older builds send image URLs, which `createPost` ignores, and read comments in a way the new rules refuse.

## If the project already has data

- Posts from before this version can carry image URLs under `uploads/{uid}/`, and signed posts and comments can carry a mask. Both can identify people. Remove or rewrite them before launch.
- Blocks from the old `blockedAuthors` and `blockedPosts` lists stop applying. They linked anonymous posts to each other and can be deleted.
- `npm run migrate:dry` previews the older `authorUid` migration.

## Android and iOS

`google-services.json` uses the package name `com.example.anonu`. Register your own package name and replace the file before publishing. iOS needs a `GoogleService-Info.plist`.
