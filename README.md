# KDM Calculator — Football Bet Tracker

A bet tracker for you and a friend. Each of you logs your own bets — stake,
odds, result — and can look up each other's ledger any time to see how the
other's doing: their picks, stakes, and win/loss record.

Bets are saved in a small free online database (Firebase), so they show up
on both your phones — not just the one you typed them into.

## What you'll need to set up (about 15 minutes, one-time)

This is a bit more setup than a plain webpage because "see my friend's bets
on my phone" needs somewhere online for the data to live. Two things:

1. A free Firebase project (Google's database service) — **you set this up
   once**, using your own Google account.
2. A GitHub repo with Pages turned on — same as any static site.

Do them in this order: Firebase first, then GitHub, because you'll paste a
Firebase config into a file before it goes up on GitHub.

## Part 1 — Set up your shared database (Firebase)

1. Go to **console.firebase.google.com** and sign in with any Google account.
2. Click **Add project**. Name it anything (e.g. "bet-tracker"). You can
   turn off Google Analytics when it asks — you don't need it.
3. Once the project loads, click the **web icon (`</>`)** on the project
   overview page to register a web app. Give it any nickname. You do **not**
   need Firebase Hosting — skip that checkbox.
4. Firebase will show you a code block that looks like this:
   ```js
   const firebaseConfig = {
     apiKey: "AIzaSy...",
     authDomain: "bet-tracker-xxxxx.firebaseapp.com",
     projectId: "bet-tracker-xxxxx",
     storageBucket: "bet-tracker-xxxxx.appspot.com",
     messagingSenderId: "123456789",
     appId: "1:123456789:web:abc123"
   };
   ```
   Keep this tab open — you'll copy these values in a minute.
5. In the left sidebar, click **Build → Firestore Database → Create
   database**. Pick any region close to you. When it asks about security
   rules, choose **test mode** for now — you're about to replace it with a
   permanent rule anyway, so the 30-day test-mode expiry won't matter.
6. Click the **Rules** tab at the top of the Firestore page. Delete
   whatever's there and paste this in instead:

   ```
   rules_version = '2';
   service cloud.firestore {
     match /databases/{database}/documents {
       match /ledgers/{name}/bets/{betId} {
         allow read, write: if true;
       }
     }
   }
   ```

   Click **Publish**. This is a permanent rule, not a temporary one — it
   won't expire the way test mode does.

   **Be clear on what this rule means:** anyone who has your site's URL and
   knows (or guesses) a name can read and write that name's bets. There's no
   password anywhere. That was the tradeoff you asked for — full visibility
   between you and your friend, no login step. If that ever stops being okay
   — say, the link gets shared more widely than intended — this is the file
   to come back and tighten. A next step up (not covered here, but worth
   knowing exists) would be adding real Firebase Authentication so the rule
   can check *who's* asking, not just allow everyone.

7. Back on the project overview page, click the **gear icon → Project
   settings**, scroll to "Your apps," and you'll see the same config block
   from step 4 any time you need to find it again.

## Part 2 — Put your config into the site

1. Open `firebase-config.js` in this project.
2. Replace the placeholder values with your real ones from step 4 above —
   `apiKey`, `authDomain`, `projectId`, `storageBucket`,
   `messagingSenderId`, `appId`. Every field, exactly as Firebase gave them
   to you.
3. Save the file.

If you skip this step or leave a placeholder in, the site will show a
clear "can't connect" message instead of silently failing — that's
expected, it means the config still needs filling in.

## Part 3 — Get it live on GitHub Pages

1. **Create a new repository** on GitHub (e.g. `bet-tracker`). Make it
   public — GitHub Pages needs that on a free account.
2. **Upload all these files** to it: `index.html`, `styles.css`, `app.js`,
   `firebase-config.js` (with your real values already pasted in), and this
   `README.md`. Easiest way: **Add file → Upload files**, drag them all in,
   commit. They need to stay in the same folder.
3. **Turn on Pages**: repo **Settings → Pages**. Under "Build and
   deployment," set **Source** to `Deploy from a branch`, branch `main`,
   folder `/ (root)`. Save.
4. Wait about a minute, refresh that Settings page — your live URL will show
   up, something like `https://yourusername.github.io/bet-tracker/`.
5. Send that link to your friend. Bookmark it on both your phones.

## How it actually works day-to-day

The first time either of you opens the link, it asks for a name. That name
is what your bets get filed under, and what the other person types in to
pull up your ledger.

- **Log a bet**: matchup, pick, stake, odds (American `-110`/`+150`, or
  toggle to decimal `1.91`), and result (Pending/Win/Loss/Push). Saves
  straight to the shared database — your friend's phone doesn't need to do
  anything to pick it up, it just appears.
- **"View someone else"** (button in the header): type their name, see
  their picks, stakes, and record. You can't edit or delete anything in a
  ledger that isn't yours — those buttons just aren't there when you're
  looking at someone else's.
- **"Back to my ledger"**: jumps you back to your own, editable view.
- **Not you?**: if you fat-fingered your own name on first setup, this
  fixes it — it only changes the label on this device, it doesn't move or
  rename any bets.

## Keeping your own backup

Even though bets live online now (not just in your browser), it's still
worth backing up occasionally: click **Export backup (.json)** to download
a copy of whatever ledger you're currently viewing. **Import backup** loads
one back in — only works on your own ledger, and asks whether to merge with
what's there or replace it entirely.

## Files in this repo

```
index.html          — page structure and content
styles.css           — all visual styling
app.js                — all the logic: Firestore sync, math, the identity/viewing screens
firebase-config.js    — your Firebase project's credentials (fill this in — see Part 2)
README.md             — this file
```

They all need to stay in the same folder — the files link to each other by
relative filename.

## Customizing

- **Colors**: all defined once at the top of `styles.css` under
  `:root { ... }` — change `--amber`, `--win`, `--loss`, etc.
- **Add more leagues**: in `index.html`, find `<select id="fLeague">` and
  add more `<option>` lines.
- **Page title / header text**: in `index.html` — look for "KDM Calculator" and
  "Personal Bet Tracker."

## If something's not connecting

- **"Can't connect right now" on load** → almost always means
  `firebase-config.js` still has placeholder values, or one of the values
  has a typo. Double check every field against your Firebase console.
- **Bets not showing up on the other phone** → make sure you're both using
  the deployed GitHub Pages link, not one of you opening a local copy of the
  file — a local file has no way to reach the internet database.
- **Accidentally broke the security rule** → go back to Firestore → Rules in
  the Firebase console and re-paste the rule from Part 1, step 6.

## A note on responsible betting

This tool tracks numbers, it doesn't offer advice. If tracking your losses
stops feeling useful and starts feeling stressful, that's worth paying
attention to — see the National Council on Problem Gambling
(ncpgambling.org) or call/text 1-800-522-4700.
