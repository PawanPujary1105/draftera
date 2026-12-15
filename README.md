# Draftera Auction Helper

The app is a vanilla JavaScript + Vite prototype wired to the supplied Cricket Auction Master Plan.

## Run

```sh
npm run dev
```

## Plan data and behavior

- `src/data/auctionPlan.js` contains the purse, squad rules, bid increments, segment budgets and counts, and named player ceilings in the original preference order.
- The desk calculates each selected player's maximum permissible bid as the lowest of the individual ceiling, remaining category budget, and purse-protection cap.
- Enter the current auction price to see the next increment, then record a purchase or mark the player passed. Purchases, passed players, and the current selection are saved in this browser.
- `My squad` lists recorded purchases and prices, tracks progress toward the target, and keeps the unnamed icon player as a reserved slot.
- Segment cards filter the player plan; search matches player names, segments, roles, and notes.

The plan says there are 13 marquee players but supplies names and ceilings for 9. The 4 missing marquee entries are intentionally not invented. The 20,000-point purse and segment budgets are shown as points (not currency). The app supports manual tracking only; it has no live auction feed or shared database.
