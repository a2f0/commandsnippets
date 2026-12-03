import {MenuItem} from '@mui/material';
import React from 'react';

interface IProps {
  id: string;
  children?: React.ReactNode;
  onClick: (event: React.MouseEvent<HTMLLIElement>) => void;
  /** Shown, but it cannot be chosen. */
  disabled?: boolean;
  /** The id of what explains it, such as why it is disabled. */
  describedBy?: string | undefined;
}

const StyledMenuItem = ({
  children,
  onClick,
  id,
  disabled = false,
  describedBy,
}: IProps) => {
  return (
    <MenuItem
      id={id}
      onClick={onClick}
      disabled={disabled}
      aria-describedby={describedBy}
      sx={theme => ({
        fontSize: 13,
        background: theme.palette.background.default,
        '&:hover': {
          backgroundColor: theme.selected.background,
        },
      })}
    >
      {children}
    </MenuItem>
  );
};

const memoizedStyledMenuItem = React.memo(StyledMenuItem);

export {memoizedStyledMenuItem as StyledMenuItem};
