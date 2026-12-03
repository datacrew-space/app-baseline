"use client";

import { useState } from "react";
import { Button, Notice, Stack } from "@datacrew-space/ui-kit";

/** The page's one interactive part: a click changes what is shown, which only happens once React has hydrated. */
export function Counter() {
  const [count, setCount] = useState(0);
  return (
    <Stack>
      <Notice title={`Count: ${count}`} />
      <Button variant="primary" onClick={() => setCount((value) => value + 1)}>
        Add one
      </Button>
    </Stack>
  );
}
