# ADR-0011: Approvals enforced by the server, and a public flag per item

- **Status:** Accepted
- **Date:** 2026-12-01
- **Resolves:** items auto-added on a device that doesn't yet know a travel is shared, which reach the travel unreviewed; items approved for an album's or travel's members that become public through a link added later
- **Changes requirements:** amends REQ-036, REQ-076; adds REQ-092 to REQ-096
- **Amends:** [ADR-0006](0006-public-media-location.md) (public links show only items approved as public; video copies only for those); [ADR-0007](0007-travels.md) (the server accepts auto-added entries only while a travel is private, and a share only over what the review covered; a public link asks for public approval); [ADR-0008](0008-items-in-many-albums.md) (a public link on an album shows only items approved as public)

## Context

ADR-0007 keeps photos from reaching other people without approval. Nothing is added to a shared or public travel automatically, and each item's owner approves candidates full screen. Making a private travel shared first runs that review over the items already in it. Approvals are data: a `manual` entry means approved, and a `TravelExclusion` means declined. They sync like any change, so the review works offline.

Two parts of this rely on each device's own view of the travel, which can be days old:

- **Which rule applies.** Each device chooses between auto-add (private) and review (shared) from its last copy of the travel. Take an owner with a phone and a tablet:
  1. Monday: both know the travel "Italy" as private. The tablet goes offline.
  2. Tuesday: the tablet imports 40 photos taken in Italy. The rule creates 40 `auto` entries in its outbox, which is right for a private travel.
  3. Wednesday: on the phone, the owner reviews the 120 entries the phone knows and shares the travel with a friend.
  4. Thursday: the tablet comes online and pushes before it pulls (ADR-0003 decision 4). The server accepts the 40 entries into a shared travel, and the friend sees them on their next pull. Nobody reviewed them.
- **What the review covered.** The review runs over the entries the phone knows, possibly offline, and the share is sent later. Entries that reach the server in between are never reviewed, even with no device offline.

Approval for members is also not approval for the public:

- A travel that already has members can get a public link later. REQ-076 runs a review only when a *private* travel is shared, so contributors' items, approved for members, become public.
- Albums have no review at all: items are added to them deliberately. A public link on a shared album publishes every contributor's items, though they chose to show them to members only.

More facts:

- Every entry is written in a transaction that also moves its scope's head (ADR-0003). A condition on another record of the same scope costs one more check in that transaction.
- Every album and travel entry carries a copy of its item's metadata, which the server rewrites whenever the item changes (ADR-0008). `public-viewer` can check anything on the item without reading the item's home scope.
- Only the owner's devices write to a private travel, apart from the server rewriting those copies.

Decision drivers, in priority order:

1. Nothing reaches members or the public without the item owner's approval, whatever each device knows.
2. Showing an item publicly is a separate consent from showing it to members.
3. Approvals keep working offline and sync as data.
4. The server checks each rule inside transactions and records it already has.
5. Few prompts.

## Decision

### 1. The server accepts `auto` entries only for private travels

- The travel record holds `shared`: true while the travel has a member other than its owner, or a public link that hasn't been removed. The transactions that add and remove members and links keep it up to date. An expired link still counts until it's removed, so the field changes only in a transaction.
- Creating an `auto` entry carries a condition: the travel's `shared` is false. If it fails, the server answers that the travel is shared.
- The device then drops the entry from its outbox and puts the item into its own review queue for that travel (ADR-0007 decision 5). The owner reviews it offline if need be, and approving creates a `manual` entry.
- A device that learns from a pull that a travel is shared does the same with any `auto` entries for it still in its outbox, without sending them.
- A removal made by the rule carries the matching condition: the entry is still `auto`. An entry approved on another device, and so `manual` now, is never removed by a device that hasn't seen the approval yet.

### 2. A share commits only over what was reviewed

Making a private travel shared, by adding its first member or creating a public link, goes in this order:

1. The owner reviews the travel's entries (ADR-0007 decision 5), and the device pushes the results.
2. The device pulls the travel. Its own changes come back and move its cursor. If entries arrived that need review, it reviews them and goes back to step 1.
3. The device sends the share with its cursor for the travel. The server uses that number as the expected head in the ADR-0003 transaction, instead of reading the current head.

If anything reached the travel since that pull, the head has moved and the server refuses the share. The device pulls again and reviews anything new. If nothing needs review, for example when only the server rewrote a metadata copy, it resends the share without asking.

Together with decision 1, entries that reached the travel before the share were reviewed, and entries arriving after it are refused unless approved.

### 3. Every item carries a public flag

- Every photo, video and note has a `public` field: its owner's approval to show it to anyone with a public link. It's off by default.
- Only the item's owner sets it, as for every item field (ADR-0008 decision 1). It is set offline, stamped (ADR-0004) and synced in lane 1.
- It is **global**: an item approved as public can appear in every album and travel with a public link that holds it, and turning the flag off withdraws it from all of them at once.
- It is separate from entries. An entry means the album's or travel's members may see the item; the flag means anyone with a link may.
- The flag is part of the metadata copied into each entry, so the server rewrites the copies when it changes.

### 4. Public links show only approved items

- `public-viewer` returns an entry only if its copy says the item is public. Other items don't appear in any form: no placeholder, no count.
- Withdrawing approval takes effect on the next request. Presigned URLs already issued are short-lived (ADR-0006).
- `public-media` makes location-free copies only of videos approved as public. The daily purge deletes a copy once its video is no longer approved, or no album or travel holding it has an active link.

This holds for albums and travels alike, and doesn't depend on any device applying the rules correctly.

### 5. Asking for public approval

Public approval is asked for with the same full-screen review as ADR-0007, on the devices of each item's owner. It never blocks anything else.

| When | Who is asked | Choices |
|---|---|---|
| A **private travel** gets a public link | the owner, over every entry, before the link is created (decision 2) | **Show publicly** (`manual` entry, flag on) or **Skip** (entry removed, exclusion) |
| A **travel with members**, or any **album**, gets a public link | each item's owner, for their items not yet approved | **Show publicly** or **Members only** |
| An item qualifies for a **travel with a link** (REQ-075) | the item's owner | **Show publicly**, **Members only** (if the travel has members) or **Skip** |
| An item is **added to an album with a link** | the item's owner, afterwards | **Show publicly** or **Members only** |

- An item already approved as public isn't asked about again.
- Until its owner answers, an item stays visible to members only. Nothing is removed from an album or travel for lack of public approval.
- Creating the link asks the creator about their own items first, so the public page isn't empty when the link is shared. Contributors are asked when their devices next sync.
- The item's screen has a **Show publicly** switch, so the owner can give or withdraw approval at any time.

## Considered options

1. **Trusting each device's view of the travel,** as before. Rejected: a device that was offline when the travel was shared publishes unreviewed items to its members.
2. **Keeping refused `auto` entries on the server as pending, hidden from members.** Rejected: members pull the whole travel scope, so a hidden record would still reach their devices. Refusing keeps the scope free of unapproved records.
3. **Pulling before pushing,** so a device learns of the share first. Rejected as the fix: it narrows the window but can't close it, since the travel can be shared between the pull and the push. Decision 1 makes the order irrelevant.
4. **Checking the share against a count of `auto` entries** instead of the scope head. More precise, but it needs a counter kept up to date on every entry write, while the head is already read on every write.
5. **Approval per album or travel** instead of one flag per item: the flag on each entry. Finer control, but every public place asks again. Rejected (user decision).
6. **Treating approval for members as approval for the public.** Rejected: contributors' items would go public through someone else's link.
7. **Showing a placeholder for unapproved items** on public pages. Rejected: it reveals that more content exists.
8. **Removing unapproved items from an album or travel when it gets a link.** Rejected: members would lose items they could already see.

## Consequences

- **Good:**
  - no item reaches members or the public without its owner's approval, even when devices' views of a travel are days old;
  - public is an explicit consent per item, given once and withdrawn everywhere with one switch;
  - contributors' items never go public through someone else's link;
  - the server checks are a condition in existing transactions and a field in existing copies;
  - fewer location-free video copies, only for videos approved as public.
- **Bad:**
  - one more field on every item and in every entry's copy;
  - a share can be refused and need another look at new entries;
  - items auto-added on a device that learned of the share too late come back as review prompts;
  - a new public page shows only what owners have approved, so contributors' items appear only once they answer;
  - the review screen gains public choices, and the item screen a switch.
- **Follow-ups:**
  - sync LLD: the refusal answers, turning refused or unsent `auto` entries into review candidates, and the share's retry loop;
  - data-model LLD: `public` on items and in entry copies, `shared` on travels;
  - a UX design for the review choices and the switch.

## Parameters

None.

## Validation spike

1. When a transaction fails, DynamoDB's cancellation reasons tell the server which condition failed. The server can then answer "travel is shared" or "travel changed since the review" instead of retrying as it does when another write took the head.

## References

- [HLD](../hld.md) §2, §6, §7, §8, §10; [requirements](../requirements.md) REQ-036, REQ-066, REQ-071, REQ-075–REQ-077, REQ-092–REQ-096.
- [ADR-0003](0003-sync-scopes.md) (scope heads, push before pull), [ADR-0004](0004-conflict-versioning.md) (field stamps), [ADR-0006](0006-public-media-location.md) (public links), [ADR-0007](0007-travels.md) (auto-add and review), [ADR-0008](0008-items-in-many-albums.md) (entries and their copies).
