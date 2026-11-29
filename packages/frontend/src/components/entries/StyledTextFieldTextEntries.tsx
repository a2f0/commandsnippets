import {TextField} from '@mui/material';
import React, {useEffect} from 'react';
import {activeSearch} from '../../lib/shared';
import {useAppConfig} from '../../lib/state/appState';
import {outlinedFieldSx} from '../../theme/sx';

interface IStyledTextFieldProps {
  id: string;
  value: string | null;
  onChange: (e: React.ChangeEvent<HTMLInputElement>) => void;
}

const StyledTextFieldTextEntries = ({
  id,
  value,
  onChange,
}: IStyledTextFieldProps) => {
  const appConfig = useAppConfig();
  const inputRef = React.useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (appConfig.activeSearch === activeSearch.entries) {
      inputRef.current?.focus();
    }
  }, [appConfig.clickCount, appConfig.activeSearch]);

  return (
    <TextField
      autoComplete="off"
      inputRef={inputRef}
      value={value}
      id={id}
      color="secondary"
      onChange={onChange}
      variant="outlined"
      slotProps={{htmlInput: {sx: {pl: 0.5, pt: 0.5, pb: 0.5, pr: 0}}}}
      sx={{
        ml: 0.5,
        width: 250,
        padding: 0,
        ...outlinedFieldSx,
      }}
    />
  );
};

const memoizedStyledTextFieldTextEntries = React.memo(
  StyledTextFieldTextEntries
);

export {memoizedStyledTextFieldTextEntries as StyledTextFieldEntries};
