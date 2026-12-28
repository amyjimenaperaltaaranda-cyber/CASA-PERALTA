# Reglas sugeridas de Firestore

En el uso diario la app **nunca borra** documentos:

- Borrar un lote = ponerle `deletedAt` (borrado suave). Se restaura desde el post-it **Historial** de la refri.
- `movements` es el historial unificado (crear, editar, borrar, restaurar, uso, revisión, canastas, voz). Solo se agrega.
- `hampers` guarda el nivel de las canastas de ropa sucia.
- `products` guarda los productos nuevos que crea la familia (con sus reglas ya copiadas). Quitar un producto solo pone `deletedAt`.
- `productSettings` guarda las medidas de cocina (cuánto pesa la taza de la casa) y el frasco de cada producto.
- `meta/inventory` marca que la casa **empezó de cero**: desde entonces la app ya no siembra el inventario de ejemplo.

La única excepción es **Empezar de cero** (engranaje de la tarjeta de la administradora): descarga un respaldo y
luego sí borra documentos. Por eso borrar solo se permite a la cuenta de Google de la administradora.

Copia estas reglas dentro de `match /databases/{database}/documents { … }` y cambia `CORREO_DE_AMY` por el mismo
correo de `NEXT_PUBLIC_ADMIN_EMAIL` (en minúsculas):

```
function signedIn() {
  return request.auth != null;
}
function isAdmin() {
  return signedIn()
    && request.auth.token.email == 'CORREO_DE_AMY'
    && request.auth.token.email_verified == true;
}

match /lots/{id} {
  allow read, create, update: if signedIn();
  allow delete: if isAdmin();          // la app usa borrado suave; solo «Empezar de cero» borra
}
match /movements/{id} {
  allow read, create: if signedIn();
  allow update: if false;              // historial de solo-agregar
  allow delete: if isAdmin();
}
match /products/{id} {
  allow read, create, update: if signedIn();
  allow delete: if isAdmin();
}
match /productSettings/{id} {
  allow read, create, update: if signedIn();
  allow delete: if isAdmin();
}
match /hampers/{id} {
  allow read, create, update: if signedIn();
  allow delete: if isAdmin();
}
match /petTracker/{day} {
  allow read, create, update: if signedIn();
  allow delete: if isAdmin();
}
match /meta/{id} {
  allow read: if signedIn();
  allow write: if isAdmin();           // meta/inventory: marca de «Empezar de cero»
}
```

El historial se lee ordenado por `at`; Firestore lo resuelve solo (índice de un campo), no necesitas crear índices.

> Recordatorio de seguridad: cada dispositivo abre una sesión anónima, así que `signedIn()` deja leer y escribir el
> inventario a cualquiera que abra la URL (el PIN se comprueba en el navegador). Ver `docs/ARQUITECTURA.md`, sección 11.
