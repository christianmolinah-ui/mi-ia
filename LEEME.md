# Mi IA

App propia de chat para Android y iPhone que se conecta a IA gratuitas (Groq, OpenRouter y Google Gemini).
La app es la carpeta `mi-ia`. No usa librerías, anuncios, rastreadores ni servidores intermedios.

## Instalar en el celular

La carpeta debe estar publicada en una dirección `https://` (por ejemplo, GitHub Pages).

- **Android:** abra la dirección en Chrome, menú ⋮, "Agregar a la pantalla principal" o "Instalar app".
- **iPhone:** abra la dirección en Safari, botón Compartir, "Agregar a inicio".

Después cree su contraseña dentro de la app ya instalada y conecte una IA en Ajustes.

## Qué protege

- Claves y conversaciones se guardan cifradas en el teléfono. Si olvida la contraseña, no se recuperan.
- Avisa y oculta correos, teléfonos, documentos, tarjetas, cuentas y contraseñas que reconoce antes de enviar.
- Se bloquea tras 5 minutos sin uso.
- Solo puede conectarse a su propia dirección y a las tres IA.

## Qué no protege

- No reconoce nombres, direcciones, datos médicos ni secretos de trabajo: no los escriba.
- La IA sí recibe el resto del mensaje, y cada servicio aplica sus propias reglas.
- Un teléfono con virus puede ver lo que usted escribe en cualquier app.

## Probar en el computador

    node --test pruebas/core.test.js
    node pruebas/servidor.mjs

Luego abra http://localhost:4173
