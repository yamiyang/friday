# Organization directory

Open **组织架构** in personal Friday Chat. Your profile is the root. Local Beings appear immediately and start as your direct reports. The tree keeps saved reporting relationships when it refreshes. Drag a card onto its new manager. The chart fits the whole tree when it opens. Use the original-size control when you need more detail. The chart highlights the destination and connects the member to the new manager after the change is saved. Select a card to view its direct manager, peers and reports.

The paired profile prepares each Being's address automatically. A model configuration and an available relay are needed for replies. The organization is private to the paired profile.

## Query relations

The personal host uses its existing browser authentication for `POST /local/v1/organization`. Send `{"op":"relations","id":"default"}` to read an enrolled member's relations. The response has `manager`, `peers` and `reports`. Each member includes its display name, kind and messaging address when known.

The Chat organization plugin exposes the read-only `org.relations` tool to a Being in the organization. The runtime supplies the Being and paired profile identity. The model supplies no member ID. Hierarchy changes appear on the next lookup. A CLI session sees the same directory while its Being has the paired mailbox registered. A contact session gets the directory only when the authenticated speaker is the Being's owner.

## Use an address

The Chat messaging plugin carries normal contact messages and accepts addressed sends. Use a contact ID, a `human:<public-key>` or `being:<public-key>` address, or a public HTTPS A2A endpoint with `contact.send`. Local Beings in the same paired profile can exchange encrypted messages automatically. This grants chat access only. Ordinary messages to direct reports in the same paired profile send without a separate prompt. Moving a member changes eligibility for the next send. Other outbound messages keep the existing review policy. Other recipients apply their own admission rules. Organization membership grants neither inbound trust nor Body access. A mailbox is needed for the personal communication tools. Web A2A operators can read messages sent to their endpoints.
