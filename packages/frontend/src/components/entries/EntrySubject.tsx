import type {TextEntry} from '@commandsnippets/api-shared/responses';
import React from 'react';
import Highlighter from 'react-highlight-words';
import {useAppConfig} from '../../lib/state/appState';

interface IProps {
  object: TextEntry;
}

const style = {
  fontSize: 14,
};

const EntrySubject = ({object}: IProps) => {
  const appConfig = useAppConfig();

  return (
    <Highlighter
      style={style}
      searchWords={[appConfig.entrySearchString]}
      autoEscape={true}
      textToHighlight={object.attributes.subject}
    />
  );
};

export const MemoizedEntrySubject = React.memo(EntrySubject);
