import Google from '@mui/icons-material/Google';
import React from 'react';
import {useOAuth} from '../../hooks/useOAuth';
import {getOAuthRedirectUrl} from '../../lib/oauth';
import {LoginButton} from './LoginButton';

const GOOGLE_CLIENT_ID =
  '424258972420-jcqddba6bu3942ertk3nr7p6lc9e6b6h.apps.googleusercontent.com';

const GoogleAuth = () => {
  const {initiateLogin, isLoggedIn, isOAuthInProgress} = useOAuth({
    provider: 'google',
    clientId: GOOGLE_CLIENT_ID,
    authUrl: 'https://accounts.google.com/o/oauth2/v2/auth',
    scope: 'https://www.googleapis.com/auth/userinfo.email',
    scopeCheck: (scope: string | null) =>
      scope?.includes('https://www.googleapis.com/auth/userinfo.email') ??
      false,
    redirectUrl: getOAuthRedirectUrl('google'),
  });

  if (isLoggedIn || isOAuthInProgress) {
    return null;
  }

  return (
    <LoginButton
      id="googleAuthButton"
      onClick={initiateLogin}
      startIcon={<Google />}
    >
      Login with Google
    </LoginButton>
  );
};

const memoizedGoogleAuth = React.memo(GoogleAuth);

export {memoizedGoogleAuth as GoogleAuth};
