import {act, screen, waitFor, within} from '@testing-library/react';
import invariant from 'invariant';
import {apiClient} from '../../src/lib/api/apiClient';
import {assignLoggedInCookie} from '../util/assignLoggedInCookie';
import {serveMockApi} from '../util/msw';
import {observeSyncWork} from '../util/observeSyncWork';
import {signIn, store, TEST_USER} from '../util/signIn';
import {renderAppAt} from '../util/TestAppRouter';

serveMockApi();
let syncWork: ReturnType<typeof observeSyncWork>;
// Finish the mounted fixture before MSW removes its handlers and DB reset.
afterEach(async () => {
  await syncWork.finish();
  expect(syncWork.syncAll).toHaveBeenCalledTimes(1);
});
beforeEach(async () => {
  signIn();
  syncWork = observeSyncWork(TEST_USER);
  assignLoggedInCookie();
  // The mock API's fixtures (entries 1 to 4) are all in tag 1: entry 1 in
  // tags 3 and 2 as well, and one more in no tag.
  await apiClient.forVersion(1).tagEntry('3', '1');
  await apiClient.forVersion(1).tagEntry('2', '1');
  await apiClient
    .forVersion(1)
    .createEntry({subject: 'entry-9-subject', body: 'body'});
});

/** The row of the entry with this subject. */
async function rowOf(subject: string) {
  const row = (await screen.findByText(subject)).closest(
    '[data-row-kind="entry"]'
  );
  invariant(row instanceof HTMLElement, `${subject} is in a row`);
  return row;
}

/** The tags shown under the entry with this subject. */
async function tagsUnder(subject: string) {
  const list = within(await rowOf(subject)).queryByRole('list', {
    name: 'Tags',
  });
  return list === null
    ? []
    : within(list)
        .getAllByRole('listitem')
        .map(item => item.textContent);
}

async function expectTags(subject: string, names: string[]) {
  // The first load syncs the tags, entries and junctions before any show.
  await waitFor(async () => expect(await tagsUnder(subject)).toEqual(names));
}

describe('The tags under each entry in the list', () => {
  it('on a tag list, are the entry’s other tags, by name', async () => {
    renderAppAt('/test/test-tag-1');

    await expectTags('entry-1-subject', ['test-tag-2', 'test-tag-3']);
    // In this tag alone: no tags under it.
    expect(await tagsUnder('entry-2-subject')).toEqual([]);
  });

  it('on another tag’s list, leave that tag out', async () => {
    renderAppAt('/test/test-tag-2');

    await expectTags('entry-1-subject', ['test-tag-1', 'test-tag-3']);
  });

  it('on the all-entries list, are all of the entry’s tags', async () => {
    renderAppAt('/test?entries=all');

    await expectTags('entry-1-subject', [
      'test-tag-1',
      'test-tag-2',
      'test-tag-3',
    ]);
    await expectTags('entry-2-subject', ['test-tag-1']);
    expect(await tagsUnder('entry-9-subject')).toEqual([]);
  });

  it('are labels, not buttons or links', async () => {
    renderAppAt('/test?entries=all');
    await expectTags('entry-2-subject', ['test-tag-1']);

    const list = within(await rowOf('entry-2-subject')).getByRole('list', {
      name: 'Tags',
    });
    expect(within(list).queryAllByRole('button')).toEqual([]);
    expect(within(list).queryAllByRole('link')).toEqual([]);
  });

  it('are none on the untagged list', async () => {
    renderAppAt('/test?entries=untagged');

    expect(await tagsUnder('entry-9-subject')).toEqual([]);
  });

  it.each([
    ['/test/test-tag-1', ['test-tag-2', 'test-tag-3']],
    ['/test?entries=all', ['test-tag-1', 'test-tag-2', 'test-tag-3']],
  ])('on %s, are hidden while Show Other Tags is off', async (route, names) => {
    renderAppAt(route);
    await expectTags('entry-1-subject', names);

    act(() => store.setShowOtherTags(false));
    expect(screen.queryAllByRole('list', {name: 'Tags'})).toEqual([]);

    act(() => store.setShowOtherTags(true));
    expect(await tagsUnder('entry-1-subject')).toEqual(names);
  });
});
