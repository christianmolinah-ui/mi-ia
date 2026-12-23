# Mi IA

App propia de chat para Android y iPhone que se conecta a IA gratuitas (Groq, OpenRouter, Google Gemini y Mistral).
La app es la carpeta `mi-ia`. No usa librerías, anuncios, rastreadores ni servidores intermedios.

Dirección: https://christianmolinah-ui.github.io/mi-ia/

## Instalar en el celular

- **Android:** abra la dirección en Chrome, menú ⋮, "Agregar a la pantalla principal" o "Instalar app".
- **iPhone:** abra la dirección en Safari, botón Compartir, "Agregar a inicio".

Después cree su contraseña dentro de la app ya instalada y conecte una IA en Ajustes.

## Solo mientras sea gratis

Si una IA pide saldo, la app la pone en pausa y sigue con las demás. La prueba otra vez al día siguiente, o antes con "Volver a probar" en Ajustes.
La app no puede ver su facturación: si carga saldo o registra una tarjeta en un servicio, el uso puede costarle.

## Cambio automático

La app usa una IA gratuita y, cuando llega a su límite, pasa sola a la siguiente sin avisar. Si todas descansan, espera hasta minuto y medio.
Solo muestra un mensaje si ninguna respondió. Mientras más IA gratuitas conecte, menos pasará.
Gemini solo participa si usted marca su casilla en Ajustes. El modo niñas rota entre los modelos de Groq.

## Voz y fotos

- **Conversar:** hable con naturalidad; al callarse, la app responde en voz alta y vuelve a escuchar. Tocar la imagen la interrumpe. El micrófono se apaga con "Terminar", al salir de la app o tras 12 segundos sin voz.
- **Dictar (🎤):** toque para hablar y otra vez para terminar. El texto queda en el cuadro para revisarlo antes de enviar. El audio va a Groq, sin ocultar datos.
- **Fotos (📷):** antes de enviar se pueden tapar partes con el dedo. Se elimina la ubicación, no se guardan y desaparecen al bloquear la app.
- **Modo niñas:** ambas empiezan apagadas. Se autorizan en Ajustes, Modo familia. Cada foto se revisa antes de responder, pero para eso ya se envió a la IA.

## Modo familia

1. La persona adulta crea su cuenta de Groq (gratis) y conecta la clave en Ajustes.
2. En la consola de Groq, Data Controls, puede activar "Zero Data Retention".
3. En Ajustes, "Modo familia": crea el código de adulto, pone un apodo, la edad, las palabras privadas y el teléfono de confianza, y autoriza Groq.
4. La niña personaliza a su compañía: nombre, personaje, color, accesorio, papel y forma de ser.

Al entrar, la app pregunta "¿Quién eres?". La persona adulta entra con su código y puede usar todas las IA. Al bloquear o reabrir, vuelve al modo niñas.

Para abrir la app se usa la contraseña. El código de adulto protege los ajustes y el borrado de chats: no lo comparta con ellas.
Usa Groq, cuyo titular debe ser mayor de edad y responde por el uso de menores, o Mistral, que admite menores con autorización pero pide saldo.
No usa Gemini, que prohíbe apps para menores, ni OpenRouter.
La app revisa cada respuesta con un segundo modelo antes de mostrarla. Si el filtro falla, no muestra nada.

## Qué protege

- Claves y conversaciones se guardan cifradas en el teléfono. Si olvida la contraseña, no se recuperan.
- Reconoce y oculta correos, teléfonos, documentos, tarjetas, cuentas y contraseñas antes de enviar.
- Se puede entrar con Face ID o huella (en iPhone, iOS 18 o posterior). La cara nunca llega a la app: el teléfono solo entrega una llave.
- Se bloquea tras 5 minutos sin uso (30 en modo familia).
- Solo puede conectarse a su propia dirección y a las cuatro IA.

## Qué no protege

- Fuera del modo familia no reconoce nombres, direcciones, datos médicos ni secretos de trabajo: no los escriba.
- Ningún filtro es perfecto, tampoco el del modo familia: acompañe a las niñas y lea sus chats con ellas.
- La IA sí recibe el resto del mensaje, y cada servicio aplica sus propias reglas.
- Un teléfono con virus puede ver lo que usted escribe en cualquier app.

## Probar y publicar cambios

    node --test pruebas/core.test.js
    node pruebas/servidor.mjs

Para publicar, suba `main` y luego la carpeta de la app:

    git subtree push --prefix=mi-ia origin gh-pages
