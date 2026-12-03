"use client";

import { useEffect, useState } from "react";

// A click only counts once React has hydrated the page; data-hydrated says when that has happened.
export default function Counter() {
  const [count, setCount] = useState(0);
  const [hydrated, setHydrated] = useState(false);
  useEffect(() => setHydrated(true), []);
  return (
    <div>
      <button id="inc" data-hydrated={String(hydrated)} onClick={() => setCount((value) => value + 1)}>
        Increment
      </button>
      <p id="count">count: {count}</p>
    </div>
  );
}
