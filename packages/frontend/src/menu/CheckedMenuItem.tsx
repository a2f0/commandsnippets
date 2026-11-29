import {ListItemIcon} from '@mui/material';
import type React from 'react';
import {StyledCheckIcon} from '../styled/StyledCheckIcon';
import {StyledMenuItem} from './StyledMenuItem';

interface IProps {
  id: string;
  checked: boolean;
  onClick: () => void;
  children: React.ReactNode;
}

/** A menu item showing a leading check icon while `checked`. */
export const CheckedMenuItem = ({id, checked, onClick, children}: IProps) => (
  <StyledMenuItem id={id} onClick={onClick}>
    <ListItemIcon>{checked && <StyledCheckIcon />}</ListItemIcon>
    {children}
  </StyledMenuItem>
);
