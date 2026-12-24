import React from 'react';
import { GoogleOAuthProvider } from '@react-oauth/google';
import VenueLoginScreen from './VenueLoginScreen';

const GOOGLE_CLIENT_ID = process.env.REACT_APP_GOOGLE_CLIENT_ID || '';

/* The venue sign-in on a venue's own link (ClaimVenuePage.js), with Google's script around it as in
   App.js. A file of its own, so the link's page does not wait for it. */
const ClaimSignIn = (props) => (GOOGLE_CLIENT_ID
  ? <GoogleOAuthProvider clientId={GOOGLE_CLIENT_ID}><VenueLoginScreen {...props} /></GoogleOAuthProvider>
  : <VenueLoginScreen {...props} />);

export default ClaimSignIn;
