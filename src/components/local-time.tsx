'use client';

import { useEffect, useState } from 'react';

/**
 * A timestamp in the viewer's own time zone and format. The server cannot know either,
 * so it renders the plain date and the browser fills in the local time after loading
 * (formatting on both sides would make the page's text differ and break hydration).
 */
export function LocalTime({ iso }: { iso: string }) {
  const [text, setText] = useState(iso.slice(0, 10));
  useEffect(() => {
    setText(new Date(iso).toLocaleString());
  }, [iso]);
  return <time dateTime={iso}>{text}</time>;
}
