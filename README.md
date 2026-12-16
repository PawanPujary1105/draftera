# Draftera Auction Helper

The app is a vanilla JavaScript + Vite auction tracker backed by Firebase Firestore.

## Run

```sh
npm run dev
```

## Plan data and behavior

- `src/data/auctionPlan.js` provides the initial plan seed. On first run, the app writes it to `draftera/auctionPlan`; subsequent runs load the plan from Firestore.
- Add players or enter bulk-removal mode from the Player plan view; selected removals are saved to Firestore and synced to other open clients. Players with recorded purchases or sales cannot be removed.
- Edit player name, role, segment, or individual max from Player plan; edits are blocked after a purchase or sale. Roles use the Batter, Pace bowler, Allrounder, and Spin bowler options.
- Budget strategy lets you edit each segment's budget and min/max player range; changes are saved to Firestore and synced to other open clients.
- Auction progress is stored in `draftera/auctionSession`. Updates are saved to Firestore and remote session changes are read in real time.
- If an existing browser-only session is found and Firestore has no session yet, it is imported once and the old browser copy is removed.
- Firestore security rules must allow the intended users to read and write both documents, including updating `auctionPlan` for player edits. Do not use open production rules.
- Player ceilings and category budgets are guidance; the purse-protection cap constrains purchases.
- Enter the current auction price to see the next increment, then record a purchase or mark the player passed. Purchases, passed players, team names, and the current selection are saved in Firestore.
- `My squad` lists recorded purchases and prices, tracks progress toward the target, and keeps the unnamed icon player as a reserved slot.
- Opponent teams are removed from the sale dropdown at the maximum squad size; their roster progress is shown against that maximum.
- Player roles are shown in the player plan, live desk, My squad, and opponent rosters. Segment cards filter the player plan; search matches player names, segments, and roles.

The plan says there are 13 marquee players but supplies names and ceilings for 9. The 4 missing marquee entries are intentionally not invented. The 20,000-point purse and segment budgets are shown as points (not currency). The app supports manual tracking only; it has no live auction feed.
