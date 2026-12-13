"use client";

import { useEffect, useState } from "react";

export function ResultActivity() {
  const [count, setCount] = useState<number | null | undefined>(undefined);
  useEffect(() => {
    const controller = new AbortController();
    fetch("/api/_site/result-activity", { signal: controller.signal })
      .then(async (response) => {
        if (!response.ok) throw new Error("Activity unavailable");
        const { count } = await response.json();
        setCount(Number.isSafeInteger(count) && count >= 0 ? count : null);
      })
      .catch(() => { if (!controller.signal.aborted) setCount(null); });
    return () => controller.abort();
  }, []);

  return <p role="status">{count === undefined ? "" : count === null ? "Result activity for the past 7 days is unavailable." : count === 0 ? "No completed extractions were recorded in the past 7 days." : `${count.toLocaleString("en-US")} completed ${count === 1 ? "extraction" : "extractions"} recorded in the past 7 days.`}</p>;
}
