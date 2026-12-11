import type {TextEntry} from '@commandsnippets/api-shared';
import {useLayoutEffect, useMemo, useRef} from 'react';
import {
  useEntries,
  useEntryTagNames,
  useTagEntries,
  useTagNamed,
} from '../../lib/data/hooks';
import {keyOfRow} from '../../lib/data/rowKey';
import {sortEntries, sortTagEntries} from '../../lib/data/sort';
import {useTagSync} from '../../lib/data/useSync';
import {shownByKind} from '../../lib/entryKind';
import {listKey, listShown} from '../../lib/metrics/timings';
import {useRouteParam, useSearchParam} from '../../lib/router/navigation';
import {useAppState} from '../../lib/state/appState';
import {keepUnchanged} from './unchangedRows';

/** No tags under any entry. */
const NO_TAGS_SHOWN: ReadonlyMap<string, readonly string[]> = new Map();

/**
 * The names of the tags shown under each entry (`useEntryTagNames`): none
 * while Entries > Show Other Tags is off.
 */
function useShownTagNames(tagId: string | undefined) {
  const names = useEntryTagNames(tagId);
  const shown = useAppState(state => state.showOtherTags);
  return shown ? names : NO_TAGS_SHOWN;
}

/**
 * The entries the list shows: a tag's (`/:user/:tag`), or all or the
 * untagged ones (`?entries=all`, `?entries=untagged`), from IndexedDB as
 * syncs and writes store them, sorted, searched and of the kind View shows
 * (undefined until read).
 * The tag shown syncs whenever it is not synced through its revision, and
 * the first render of the list asked for with its own rows ends the
 * interaction that asked for it (`listShown`).
 */
export function useShownEntries() {
  const tag = useRouteParam('tag');
  const entriesList = useSearchParam('entries');
  const entryScope =
    entriesList === 'all' || entriesList === 'untagged' ? entriesList : null;
  const listsAll = entryScope !== null;

  const named = useTagNamed(listsAll ? undefined : tag);
  const currentTag = named?.tag;
  useTagSync(currentTag);
  const tagged = useTagEntries(currentTag?.id);
  // (Nothing to read for a tag's list.)
  const listed = useEntries(entryScope);
  // The tag the rows are of, read with them: the last tag's while the next
  // tag's are read, and none in the all or untagged list.
  const tagId = listsAll ? undefined : tagged?.tagId;
  // The tags shown under each entry: all of its tags, but the one the rows
  // are of in a tag's list (none while hidden).
  const tagNames = useShownTagNames(tagId);
  const tagOrder = useAppState(
    state => state.tagTextEntryThroughModelSortOrder
  );
  const entryOrder = useAppState(state => state.entrySortOrder);
  const search = useAppState(state => state.entrySearchString);
  const kindFilter = useAppState(state => state.entryKindFilter);
  // The rows last shown, by key: an entry that the next read (a write's,
  // which reads every row again) finds unchanged keeps its object, so only
  // the rows the write changed render again.
  const lastShown = useRef<ReadonlyMap<string, TextEntry>>(new Map());
  const sorted = useMemo(
    () =>
      listsAll
        ? listed && sortEntries(listed.entries, entryOrder, search)
        : tagged && sortTagEntries(tagged.entries, tagOrder, search),
    [listsAll, listed, tagged, entryOrder, tagOrder, search]
  );
  const shown = useMemo(() => {
    const ofKind =
      kindFilter === 'all'
        ? sorted
        : sorted?.filter(entry => shownByKind(entry, kindFilter));
    return ofKind && keepUnchanged(ofKind, lastShown.current, keyOfRow);
  }, [sorted, kindFilter]);
  // Whether the kind View shows hides every entry the list (searched) holds.
  const kindHidesAll = shown?.length === 0 && (sorted?.length ?? 0) > 0;
  useLayoutEffect(() => {
    lastShown.current = new Map(
      (shown ?? []).map(entry => [keyOfRow(entry), entry])
    );
  }, [shown]);
  // The list asked for, with its own rows: not the last list's, which the
  // queries answer with until they read the next.
  const shownList =
    entryScope !== null
      ? listKey({entries: entryScope})
      : listKey({tag: tag ?? ''});
  const ownRows = listsAll
    ? listed?.which === entriesList
    : named !== undefined &&
      named.name === tag &&
      tagged?.tagId === named.tag?.id;
  useLayoutEffect(() => {
    if (ownRows) {
      listShown(shownList);
    }
  }, [ownRows, shownList]);

  return {shown, currentTag, tagId, tagNames, kindHidesAll};
}
