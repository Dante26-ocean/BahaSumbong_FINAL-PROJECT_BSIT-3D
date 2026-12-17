// Local Node.js backend
 const LOCAL_BACKEND_URL =
   'http://127.0.0.1:3000';

 // Deployed Render backend
 const PRODUCTION_BACKEND_URL =
   'https://bahasumbong-backend.onrender.com';

 const isLocalDevelopment =
   typeof window !== 'undefined' &&
   (
     window.location.hostname === 'localhost' ||
     window.location.hostname === '127.0.0.1'
   );

 // SELECT BACKEND AUTOMATICALLY


 export const BACKEND_API_BASE_URL =
   isLocalDevelopment
     ? LOCAL_BACKEND_URL
     : PRODUCTION_BACKEND_URL;

 // BUILD BACKEND API URL


 export function buildBackendApiUrl(
   endpoint: string
 ): string {

   const normalizedEndpoint =
     endpoint.startsWith('/')
       ? endpoint
       : `/${endpoint}`;

   return `${BACKEND_API_BASE_URL}${normalizedEndpoint}`;
 }
