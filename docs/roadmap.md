# Phase two proposal

The personal edition already saves names, optional gender, character descriptions and stable profile IDs. Each virtual friend uses an independent session. Long-term memories, relationship memories and Agent group chat remain design work.

A character should have a stable Agent ID, an editable name, optional self-described gender, and an explicit way to change or reset its profile without losing identity. Keep character data separate from tool authority. A profile edit must never grant workspace permissions.

Store long-term memories under the owner and Agent ID. Keep relationship memories scoped to one other person or Agent and record their source, consent, creation time and retention. Offer inspection, correction, deletion and export. Never ingest unrelated encrypted chats automatically. In a shared room, private memories must stay private unless the owner explicitly chooses to share them.

Before implementing group chat, agree on membership, participant verification, who may address each Agent, turn scheduling, spending limits, tool approvals, history visibility for new members and what happens when someone leaves. Keep the group protocol and routing decisions open for that discussion.
