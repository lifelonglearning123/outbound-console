"use client";

import { useState } from "react";
import { SubmitButton } from "@/components/SubmitButton";

/**
 * A campaign's name at the top of its pages, with a Rename link that turns it into a box to type in. Without `rename`
 * (a campaign run from elsewhere, or an archived one) it is just the name.
 */
export function CampaignTitle({ name, rename }: { name: string; rename?: (form: FormData) => Promise<void> }) {
  const [editing, setEditing] = useState(false);
  if (!rename || !editing) {
    return (
      <>
        <h2 className="text-xl font-semibold">{name}</h2>
        {rename && (
          <button type="button" className="btn-quiet px-1 py-2" onClick={() => setEditing(true)}>
            Rename
          </button>
        )}
      </>
    );
  }
  return (
    <form
      action={async (form) => {
        await rename(form);
        setEditing(false);
      }}
      className="flex flex-wrap items-center gap-2 sm:flex-nowrap"
    >
      <label className="sr-only" htmlFor="campaign-name">Campaign name</label>
      <input
        id="campaign-name"
        name="name"
        defaultValue={name}
        required
        maxLength={120}
        autoFocus
        className="field w-72 max-w-full"
        onKeyDown={(e) => {
          if (e.key === "Escape") setEditing(false);
        }}
      />
      <SubmitButton className="btn-go" pendingLabel="Saving…">Save</SubmitButton>
      <button type="button" className="btn-quiet px-1 py-2" onClick={() => setEditing(false)}>
        Cancel
      </button>
    </form>
  );
}
