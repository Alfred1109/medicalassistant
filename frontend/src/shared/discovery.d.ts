import type { Exercise } from '../types/rehab';

interface Option { value: string; label: string }
export interface LibraryItem {
  id: string; name: string; description: string; tags: string; type: string;
  video?: string; sourceUrl?: string; timestamp?: number;
}
export function browseLibrary(records: Exercise[], filters: {
  part: string; level: string; type: string; query: string; video: boolean; latest: boolean;
}, english: boolean): {
  parts: Option[]; levels: Option[]; types: Option[];
  hasVideo: boolean; hasDates: boolean; items: LibraryItem[];
};
export function loadLibrary(fetchPage: (page: { skip: number; limit: number }) => Promise<Exercise[]>): Promise<Exercise[]>;
