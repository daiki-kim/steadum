import { QueryClient } from "@tanstack/react-query";
import { describe, expect, it } from "vitest";

import { BODY_QUERY_KEY } from "@/features/body";

import { goalsKey } from "./queries";

describe("goalsKey", () => {
  it("is refreshed by every 体組成 save (they invalidate BODY_QUERY_KEY), so 目標差分 follows the records (spec 17.3)", async () => {
    const client = new QueryClient();
    client.setQueryData(goalsKey, { stale: false });
    await client.invalidateQueries({ queryKey: [...BODY_QUERY_KEY], refetchType: "none" });
    expect(client.getQueryState(goalsKey)?.isInvalidated).toBe(true);
  });
});
