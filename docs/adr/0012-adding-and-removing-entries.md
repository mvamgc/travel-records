# ADR-0012: Adding and removing entries: the latest choice wins, and nothing stays behind

- **Status:** Accepted
- **Date:** 2026-12-01
- **Resolves:** re-adding an entry, which fails against its own tombstone; pointless conflicts when devices add or remove the same entry; a choice about a travel split over two records that can disagree; removed items' metadata left in album and travel scopes; what members see of an item in the trash, and what restoring an album or travel brings back
- **Changes requirements:** amends REQ-030, REQ-072, REQ-077; adds REQ-097 to REQ-101
- **Amends:** [ADR-0003](0003-sync-scopes.md) (a read from 0 leaves out earlier tombstones); [ADR-0004](0004-conflict-versioning.md) (entries and other records with derived IDs: no creates over tombstones, no prompts on being added or removed); [ADR-0007](0007-travels.md) (every removal by a person writes an exclusion, in the item owner's scope; the rule never undoes a person's choice); [ADR-0008](0008-items-in-many-albums.md) (a removed entry keeps no copy; restoring an album revives its entries)

## Context

Album and travel entries have IDs derived from what they link, `{albumId}:{itemId}` and `{travelId}:{itemId}` (ADR-0007, ADR-0008), so two devices that make the same link make the same record. Travel exclusions have the same kind of ID. Removing one of these records tombstones it, and the tombstone is kept for a retention period (ADR-0003). A create carries the condition that no record exists (ADR-0004 decision 4), so adding the record back before its tombstone is purged fails. That happens in normal use:

- an item is removed from an album and added back the next week;
- a private travel's dates are narrowed and then widened again: the rule removes `auto` entries and then adds them back;
- a member is removed, invited again, and adds their items again;
- an item is removed from a travel, added back, and removed again, so its exclusion is created twice.

Memberships, friendships and one-per-user reactions will have the same problem if the data-model LLD gives them derived IDs.

Treating the re-add as an update of `deletedAt` avoids the failure but not the prompts. Applying a date change can rewrite more entries than one transaction holds, so it takes several. The owner's tablet can pull the new dates before all the removals, run the rule and push the same removals. Its base stamps are out of date, so under ADR-0004 that is a conflict, though both devices want the same thing. One device adding an entry while another removes it is a conflict too. ADR-0004 rules out prompts like these (driver 2).

More gaps in the same records:

- **Skip and approve can both stand.** Skipping writes an exclusion in the owner's personal scope; approving writes an entry in the travel's scope. They are different records, so a skip on one device and an approval on another are never compared, and the item ends up in the travel and excluded from it.
- **Some removals don't stick.** Only removing an `auto` entry writes an exclusion (ADR-0007 decision 3). Every entry in a shared travel is `manual`, so once the travel is private again, removing an entry leaves no exclusion, and the rule adds the item back as `auto` the next time it runs.
- **Removed items stay readable.** A tombstone keeps its copy of the item's metadata. A member who joins later reads the scope from 0 and gets the captions and locations of items removed or declined before they joined, against REQ-077.
- **Unspecified:** what members see of an item in the trash, since the copies don't say it is deleted; and which entries come back when a deleted album or travel is restored.

Decision drivers, in priority order:

1. An item removed from an album or travel can always be added back.
2. No prompts about whether an item is in an album or travel: an entry is a reference, and the item stays in its owner's library either way.
3. The app's automatic rule never undoes a person's choice.
4. Nothing removed from or declined for an album or travel stays visible to its members, including those who join later.
5. Every check is a condition in the ADR-0003 transaction, on records it already reads or writes.

## Decision

### 1. Being in an album or travel is a field

This applies to records whose ID is derived from what they link: album and travel entries, travel exclusions, and any record the data-model LLD gives such an ID, such as memberships, friendships or one reaction per user.

- Such a record is created once. Removing it sets `deletedAt` and adding it again clears it, each with a stamp (ADR-0004).
- A device asks for a state, **present** or **absent**, not for a create or an update. The server creates the record if there is none (never made, or its tombstone purged), and otherwise sets or clears `deletedAt`.
- If the record is already in that state, the request counts as applied and nothing is written. Two devices running the rule after the same date change therefore agree without a conflict.
- For a travel entry, a person's add turns an `auto` entry `manual`, as an approval does. An `auto` add never turns a `manual` entry back.
- The server reads the record, decides, and writes on condition that the record hasn't changed since the read. If it has, the server decides again, as it does when another write took the scope head (ADR-0003).

Records with random IDs, such as items, albums, travels and comments, are never created twice. Restoring one from the trash clears `deletedAt`, as before (ADR-0004 decision 7).

### 2. The latest choice wins, and a person's choice beats the rule's

Each removal and each addition records its stamp and who made it: a **person**, the travel's auto-add **rule** (ADR-0007 decision 3), or the **server** (losing access, or deleting the album or travel).

When a request asks for a different state from the one the record is in:

- **A person's or the server's request** applies if the rule set the current state, or if the request's stamp is later than the current one. Otherwise a later choice has overtaken it: the server answers `superseded`, and the device takes the current state from its next pull.
- **A rule's request** applies only over the rule's own state: an `auto` add only where there is no entry or the rule removed it, and a removal only of a live `auto` entry (ADR-0011). Otherwise the server refuses it, and the device drops it and pulls.

Neither case prompts. A stamp is later than every change its device had seen (ADR-0004 decision 1), so a user's choices keep the order they were made in. Only choices made without seeing each other are ordered by clock time.

This is the last-write-wins rule ADR-0004 left open for low-value fields (option 5). Whether an item is in an album or travel is such a field: the entry is a reference, and the item stays in its owner's library whatever happens to it. Other fields of these records, such as a member's role, keep ADR-0004's check.

### 3. A choice about a travel writes the entry and the exclusion together

A person's choice about an item in a travel is kept in two records: the entry in the travel's scope, and the `TravelExclusion` in the item owner's personal scope, where members never see it.

| Choice | Entry | Exclusion |
|---|---|---|
| **Add** or **approve** | present, `manual` | absent |
| **Remove** or **skip** | absent | present |

- **Every removal by a person writes an exclusion,** not only the removal of an `auto` entry. The rule then never adds back an item someone removed, whatever its entry's origin.
- **The exclusion goes to the item owner's scope,** even when the travel owner removes a contributor's item, so the contributor isn't asked to approve it again.
- **Both records are written in one transaction with the same stamp.** Decision 2 compares that stamp with the latest person's choice shown by either record, and both records follow the winning choice. A skip on one device and an approval on another can no longer both stand.
- **An `auto` add carries one more condition:** no live exclusion for that item and travel. A device that hasn't yet seen a removal can't bring the item back.

The rule's own results converge once every device has the same dates, capture times and exclusions. Until then, a device with old dates may briefly add or remove an `auto` entry, and the next run puts it right. Only the owner sees a private travel, and the server accepts `auto` entries only into private travels (ADR-0011), so nobody else ever sees these.

### 4. A removed entry keeps nothing of its item

- **Removal:** the server drops the entry's copy of the item's metadata. The tombstone keeps only its ID, change number, stamps and who removed it. Adding the item again writes a fresh copy.
- **An item in the trash:** the copy in each of its entries says only that the item is in the trash. Members' devices hide it, and `public-viewer` doesn't serve it. Restoring the item writes the full copies back, and the entries themselves don't change. When the item is purged, its entries are removed.
- **A deleted album or travel:** deleting it removes its entries, as before (ADR-0007, ADR-0008). Restoring it from the trash brings back the entries its deletion removed, and only those, in batches, as the `access-loss` job removes them. An item that reached the per-item maximum in the meantime stays out, and the owner is told.

### 5. Reading a scope from the start skips earlier removals

A device reads a scope from 0 when it is new, when its user joins an album or travel, and on a resync (ADR-0003 decision 6). It holds nothing from that scope that a tombstone could delete, so the server leaves out the tombstones of removals made before the read began:

- the first page returns the scope's head at that moment, and the device sends it back with each further page;
- tombstones numbered up to that head are skipped. Later ones still come, because they can remove records the device has already received.

A member who joins later gets no trace of items removed or declined before they joined, and first reads are smaller. A resync already deletes the local records its pass didn't return, so it doesn't need the tombstones either.

## Considered options

1. **A new random ID for every add.** Rejected: two devices auto-adding the same item would make two entries, which breaks ADR-0007's convergence, and finding an item's entry would need a query.
2. **A generation number in the ID** (`{travelId}:{itemId}:{n}`). Rejected: two devices adding back the same item pick the same `n`, so the collision returns one generation later, and every lookup has to find the latest generation.
3. **Deleting the record instead of tombstoning it.** Rejected: other devices would never learn of the removal, since a pull returns current records (ADR-0003).
4. **Prompting when an add and a removal meet,** as for other fields. Rejected: a prompt about a reference is pointless (ADR-0004 driver 2).
5. **Removal always wins, or addition always wins,** instead of the latest choice. Rejected: either one silently undoes a later, deliberate choice made on a device that hadn't seen the earlier one.
6. **Keeping the entry and the exclusion as independent records.** Rejected: a skip and an approval made on different devices would both stand.
7. **Keeping the metadata copy in tombstones until they are purged.** Rejected: members who join later would read removed items' captions and locations.

## Consequences

- **Good:**
  - an item can be removed from and added back to an album or travel any number of times;
  - adding and removing items never prompts, and devices running the rule agree;
  - the rule never undoes a person's choice, on any device;
  - a choice about a travel can't leave an item both in it and excluded from it;
  - removed and declined items leave nothing for members to read, including members who join later;
  - first reads of a scope are smaller;
  - an item in the trash disappears for members and comes back when restored; a restored album or travel holds what it held before.
- **Bad:**
  - two choices made without seeing each other are settled silently; the user sees the result, not a prompt;
  - entries and exclusions record who made each change;
  - every person's choice about a travel writes to two scopes, and every `auto` add checks one more record;
  - the server reads an entry before writing it;
  - a first read carries the head it started from;
  - restoring an album or travel runs as a background job.
- **Follow-ups:**
  - sync LLD: the present/absent request, the `superseded` and refused answers, and the first-read head;
  - data-model LLD: which records have derived IDs, who made a change, and the tombstone's shape;
  - sharing LLD: whether a deleted comment keeps its text in the album or travel scope.

## Parameters

None.

## Validation spike

1. A first read of a scope that skips tombstones fills its pages and stays cheap when most of the scope's records are tombstones. DynamoDB applies a filter after reading, so this may need a sparse index or larger reads.

## References

- [HLD](../hld.md) §4, §6, §8, §9, §10; [requirements](../requirements.md) REQ-030, REQ-045–REQ-048, REQ-059, REQ-060, REQ-062, REQ-071–REQ-078, REQ-097–REQ-101.
- [ADR-0003](0003-sync-scopes.md) (scopes, tombstones, resync), [ADR-0004](0004-conflict-versioning.md) (stamps and conflicts), [ADR-0007](0007-travels.md) (travel entries, exclusions and the rule), [ADR-0008](0008-items-in-many-albums.md) (album entries), [ADR-0011](0011-server-enforced-approvals.md) (conditions on `auto` entries).
