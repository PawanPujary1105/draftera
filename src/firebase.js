import { initializeApp } from "firebase/app";
import { getFirestore } from "firebase/firestore";

const firebaseConfig = {
  apiKey: "AIzaSyDELMYGpJ9DT89i6oYK_OhvTDeleUDfv6w",
  authDomain: "fury-on-the-board.firebaseapp.com",
  projectId: "fury-on-the-board",
  storageBucket: "fury-on-the-board.firebasestorage.app",
  messagingSenderId: "447778947814",
  appId: "1:447778947814:web:f854284329b959f4393127",
  measurementId: "G-5LXRJG3ENG",
};

const app = initializeApp(firebaseConfig);

export const db = getFirestore(app);
