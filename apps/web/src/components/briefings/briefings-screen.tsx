'use client';

import { useState } from 'react';
import { Pill } from '../ui';
import { BriefingPanel } from './briefing-panel';
import { RepurposeStudio } from './repurpose-studio';

export function BriefingsScreen({ postId = null }: { postId?: string | null }) {
  const [isRepurposing, setIsRepurposing] = useState(postId !== null);
  return (
    <div className="mx-auto max-w-2xl px-4 pb-10">
      <header className="flex flex-wrap items-center gap-3 pt-5 pb-4">
        <h1 className="text-xl font-bold tracking-tight">Briefings</h1>
        <div role="group" aria-label="View" className="flex gap-2">
          <Pill active={!isRepurposing} onClick={() => setIsRepurposing(false)}>
            Briefing
          </Pill>
          <Pill active={isRepurposing} onClick={() => setIsRepurposing(true)}>
            Repurpose
          </Pill>
        </div>
      </header>
      <main>
        {/* Both stay mounted, so that looking at one does not lose what was typed in the other. */}
        <div hidden={isRepurposing}>
          <BriefingPanel />
        </div>
        <div hidden={!isRepurposing}>
          <RepurposeStudio postId={postId} />
        </div>
      </main>
    </div>
  );
}
