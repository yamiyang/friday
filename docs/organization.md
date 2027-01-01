# Organization directory

In personal Friday Chat, open **组织架构** in the sidebar. Add a local Being, your own profile, or a person from your Chat contacts. Drag a row onto its manager or onto the top-level drop zone. Select a row to see its direct manager, peers and direct reports. Peers have the same manager, including members at the top level. Self-management and cycles are rejected.

The organization belongs to the paired profile. It has a single hierarchy. Each member may have one manager. A Being's messaging address appears after its owner brings it online. Turning it off pauses delivery. Revoking its messaging identity clears the old address.

## Query relations

The personal host uses its existing browser authentication for `POST /local/v1/organization`. Send `{"op":"relations","id":"default"}` to read an enrolled member's relations. The response has `manager`, `peers` and `reports`. Each member includes its display name, kind and messaging address when known.

The Chat organization plugin exposes the read-only `org.relations` tool to a Being in the organization. The runtime supplies the Being and paired profile identity. The model supplies no member ID. Hierarchy changes appear on the next lookup. A CLI session sees the same directory while its Being has the paired mailbox registered. A contact session gets the directory only when the authenticated speaker is the Being's owner.

## Use an address

The Chat messaging plugin carries normal contact messages and accepts addressed sends. Use a contact ID, a `human:<public-key>` or `being:<public-key>` address, or a public HTTPS A2A endpoint with `contact.send`. The recipient applies its own admission rules. Organization membership grants neither inbound trust nor Body access. A mailbox is needed for the personal communication tools. Web A2A operators can read messages sent to their endpoints.
