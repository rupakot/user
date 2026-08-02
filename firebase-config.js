/*
 * FIREBASE CONFIG — fill this in with your own project's values.
 *
 * This file connects The Ledger to a free Firebase database so you and your
 * friend can each log bets and look up each other's ledgers. Full step-by-step
 * setup instructions are in README.md under "Setting up your shared database."
 *
 * Quick version:
 *   1. Go to https://console.firebase.google.com and create a free project.
 *   2. In that project, add a "Web app" (the </> icon on the project overview page).
 *   3. Firebase will show you a config object that looks like the one below —
 *      copy your real values into firebaseConfig here.
 *   4. In the left sidebar, go to Build → Firestore Database → Create database.
 *      Start in "test mode" for now (README explains what that means and how
 *      to lock it down later).
 *   5. Save this file and reload the page.
 *
 * Until you fill in real values below, the page will show a "can't connect"
 * message instead of bets — that's expected, it's not broken.
 */

var firebaseConfig = {
  apiKey: "AIzaSyBJO8cW6v-qGwC6scAk84sKG0f9eYdpvWo",
  authDomain: "projext-c93b3.firebaseapp.com",
  projectId: "projext-c93b3",
  storageBucket: "projext-c93b3.firebasestorage.app",
  messagingSenderId: "360098531213",
  appId: "1:360098531213:web:8b99092b807b1ab2f39fc4"
};

// ---- Below this line, nothing needs editing ----

window.__firebaseReady = new Promise(function(resolve, reject){
  try{
    var isPlaceholder = !firebaseConfig.apiKey || firebaseConfig.apiKey.indexOf("YOUR_") === 0;
    if(isPlaceholder){
      reject(new Error(
        "firebase-config.js still has placeholder values. " +
        "Open that file and paste in your real Firebase project config " +
        "(see README.md for step-by-step instructions)."
      ));
      return;
    }
    if(typeof firebase === "undefined"){
      reject(new Error("Firebase library failed to load — check your internet connection."));
      return;
    }
    firebase.initializeApp(firebaseConfig);
    window.__firebaseDb = firebase.firestore();
    resolve();
  }catch(err){
    reject(err);
  }
});
