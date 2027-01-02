# Notas de desarrollo

## Cómo viaja una frase

1. La app extrae el texto del documento en el propio dispositivo y lo parte en frases (`app/src/lib/parse`, `segment.ts`).
2. Pide la frase actual y adelanta las cinco siguientes (`clips.ts`, `player.ts`). Cada petición lleva una prioridad.
3. El servidor las ordena por prioridad y se las pasa al motor cargado (`engines.py`). Si la app salta a otro sitio, cancela las que ya no sirven.
4. El audio vuelve en MP3 y se guarda en el dispositivo. La próxima vez no hace falta el servidor.

Si una frase falla siempre, la app la salta y sigue; si fallan dos seguidas, para y avisa. El audio guardado se limpia solo al pasar del límite, empezando por lo más antiguo. Para sumar lo que ocupa usa el índice `use` (`db.ts`), sin leer el audio.

La clave del audio guardado no incluye el servidor: el mismo narrador en otro ordenador suena igual.

El servidor remata cada audio con un poco de silencio. Para que no se note al pasar de un trozo a otro, el siguiente espera en un segundo reproductor y arranca un instante antes de que acabe el primero (`hold`, `link` y `overlap` en `player.ts`), y más si el corte cae en mitad de una frase. La app mide lo que tarda el dispositivo en empezar a sonar y se adelanta eso mismo. En Safari hay un solo reproductor, porque solo se fía del que se ha tocado.

## Al reanudar

La pausa guarda cuántos segundos se habían oído de la frase (`paused` en `player.ts`, y `within` en la ficha para cuando se cierra la app). Al volver, `resumeHere` dice dónde seguir según el ajuste `onResume`, y si hay que retroceder más allá de la frase, `before` cuenta hacia atrás con lo que duran de verdad los audios guardados. Son segundos de escucha: a 2×, cinco segundos son diez de audio. Ir a otro sitio a mano borra la cuenta, y esa frase se oye desde el principio. Las voces propias del navegador no se pueden mover a un segundo, así que empiezan por la frase donde cae.

## La voz de reserva

Sin servidor, o si deja de responder, `player.ts` pasa a una voz del dispositivo (`takeOver`) desde la misma frase. Al empezar cada párrafo pregunta si el servidor ha vuelto y le devuelve la lectura (`handBack`). En el navegador usa `speechSynthesis`; en Android, el motor de voz del sistema genera un WAV que suena como cualquier otra frase, y así sigue con la pantalla apagada (`device.ts`).

## La biblioteca

Cómo se ve (`LibraryView`) son tres datos: `group`, `sort` y `layout`. Los de la propia viven en los ajustes; los de la del servidor, en su `config.json` (`POST /api/view`, solo el administrador), y llegan en `/api/info`. `shelve` (`filters.ts`) reparte los documentos en baldas y `Shelves` (`View.tsx`) las pinta en las dos.

- `books.ts` decide si algo es un libro por sus metadatos, sus primeras páginas y su longitud, y saca de ahí ISBN, año, editorial y género.
- `enrich.ts` completa las fichas en segundo plano con Open Library (`catalog.ts`): una pregunta por segundo como mucho, y antes las de lo que se está mirando. Lo que la persona corrige (`own`) no se toca.
- `suggest.ts` guarda las sugerencias dos semanas en `localStorage`.
- `finder.ts` busca libros en una carpeta o, en Android, en todo el teléfono. Usa `MANAGE_EXTERNAL_STORAGE`, que Google Play solo admite en ciertos tipos de app: para publicarla allí habría que quitar esa función.

## Los marcapáginas y las notas

- Un sitio del texto se guarda como capítulo, bloque y letra (`Place`), no como número de frase: las frases se dividen de otra forma si cambia el idioma. `segmentAt` encuentra la frase de un sitio.
- `last`, en la ficha, es por dónde se iba. Va con la voz (`moveLast` en `player.ts`), pero tras un salto lejano espera a que se escuchen unos 45 segundos seguidos en el sitio nuevo, y mientras tanto se ofrece volver.
- `marks` son los marcapáginas, que solo pone y quita la persona (`marks.ts`). Una página tiene uno o no lo tiene. Antes había uno solo que hacía las dos cosas (`mark`): `upgrade` lo reparte al abrir la biblioteca.
- Cada salto que pide la persona suma uno a `jumps`, y el lector lleva allí el texto. Así la frase que suena está siempre a la vista, aunque antes se hubiera movido el texto con el dedo.
- Las notas viven en el almacén `notes` de IndexedDB (`notes.ts`). El subrayado lo pinta el navegador con `CSS.highlights`, y el papelito es un botón sin texto, para no descuadrar las posiciones de las letras. `word.ts` escribe el `.docx` a mano, con `jszip`.
- Las notas abiertas viajan todas juntas en cada `POST /api/library/{libro}/notes`, que sustituye las de ese dispositivo y devuelve las de los demás. El servidor las guarda en `notes.json`, en la carpeta del libro, y deja de dar las de un dispositivo que ya no está enlazado.
- `readAt` (`notes.ts`) dice dónde podrían leer los demás una nota: en el libro, si está en el servidor, o en el perfil, si se enseñan los libros. Estas últimas viajan con la ficha del libro en `POST /api/family/show`. Si en ninguno, no se pregunta. Al subir el libro, `startNotes` las lleva con él.

## Las notas a pie de página

Una nota va con el párrafo que la llama (`foot`, en `Block`), aparte de su texto. Así, con notas o sin ellas, los párrafos son los mismos: siguen valiendo los sitios apuntados, la huella con la que se sincroniza y las traducciones.

- Al leer un archivo se guardan todas. En un EPUB, `parse/notes.ts` averigua qué enlaces llaman a una nota y cuál es su texto; Word, ODT y RTF se pasan a esa misma forma. En un PDF, `layout.ts` separa la letra pequeña del pie de cada columna por sus números y busca la llamada en la página. Si no la reconoce, la nota va con el último párrafo de su columna.
- El texto de las notas que el libro trae al final, o bajo cada capítulo, se marca con `apart` y no se lee otra vez. Si se toca, sí.
- `withFeet` (`foot.ts`) deja en el texto solo las que se van a leer, según los ajustes (`feetOf`). Cada una son frases con `foot`, y la primera es el aviso (`label`), que se calla cuando la lee otra voz. Sus sitios van detrás del final del párrafo, a un millón uno de otro (`footStart`): el de una no depende de qué otras se leen. Junto a él se guarda por dónde seguía el texto (`after`), por si dejan de leerse.
- `onlyCites` adivina si una nota solo dice de dónde sale algo. Se puede equivocar: por eso se puede apagar.
- Al servidor que traduce, la nota `k` del párrafo `n` le llega como el párrafo `n + 1 000 000 · (k + 1)`, y `order` (`translate.py`) la pone detrás del suyo.
- Una descarga guarda con qué ajustes se contaron sus frases (`saved.feet`) y qué voz tienen las notas (`saved.foot`). Si cambian, `refoot` (`offline.ts`) vuelve a contarlas y solo pide lo que falta.
- Al recuperar las de un libro compartido, quien lo subió se las añade con `POST /api/library/{libro}/feet`. El servidor comprueba que el texto es el mismo, toma solo las notas y nunca crea el libro.
- Hasta la 1.2 las notas se tiraban. `recover.ts` las recupera: en los PDF que guardan sus páginas, sola y de uno en uno; en el resto, al añadir otra vez el archivo. Si el texto no es idéntico, no se toca nada.

## Traducir

Una traducción es el mismo documento, párrafo a párrafo, y no otro libro. En la base de datos solo se guarda el texto que cambia (`texts`, por idioma y capítulo), y `tongue.ts` compone la **cara** que se ve: su texto, su idioma y su voz. El reproductor, las notas y las descargas trabajan con esa cara y no saben cuál de las dos es.

- Un sitio del libro es un párrafo y un punto dentro de él. Lo apuntado en una traducción lleva su idioma y qué parte del párrafo es (`stamp`). Al mirarlo en el otro texto, es la frase que empieza más cerca de ese punto (`into`).
- El servidor traduce desde donde se lee, hasta 40 000 caracteres por delante (un documento más corto, entero), y sigue cuando la lectura avanza (`translate.py`). Para descargar el audio se traduce antes el libro entero.
- Un párrafo que aún no ha llegado se ve en gris, en su idioma. Si la voz lo alcanza, espera y sigue sola.
- `chores.py` lleva los encargos en memoria: nada del texto llega al disco del servidor. Los hace de uno en uno, empezando por el último que alguien ha abierto, y los demás esperan en cola. El móvil los recoge por partes, y si el servidor se reinicia pide solo lo que le falta.
- `mind.py` pone en marcha el modelo con llama.cpp cuando hay trabajo y lo apaga en cuanto no queda. Una traducción que va al paso de la lectura prepara un buen trozo de una vez, suelta la tarjeta y vuelve cuando se ha leído la mitad. Si no cabe junto a la voz, se hace lo que eligió quien lo pidió (`how`): `turn`, turnarse con ella, que siempre va delante; `wait`, esperar a que haya sitio; o `small`, traducir con el modelo pequeño. Sin elegir, el pequeño si está instalado, y si no, por turnos.
- `card.py` mira cómo está la tarjeta: lo que ocupa cada modelo de Aedo, lo que usan los demás programas y qué cabe todavía. En NVIDIA, y en AMD e Intel con Linux, son medidas del sistema; donde no las da, es lo que suele ocupar cada modelo y la app lo enseña como aproximado. También apunta en `ritmo.json` lo rápido que va cada trabajo en ese ordenador, para decir cuánto tardará antes de empezar.
- La app lo enseña en Ajustes, Tarjeta gráfica (`GET /api/card`), y antes de cada encargo (`GET /api/plan/{cast|translate|voice}`). Lo ve cualquiera, sin los títulos de los demás; solo quien administra el servidor libera un modelo o para los trabajos (`POST /api/card`).
- Cada respuesta se comprueba (`good`): ni vacía, ni con repeticiones, ni con párrafos de más. Si falla tres veces, el párrafo se queda en su idioma.

## Los personajes de una novela

Con sus voces, cada párrafo se divide entre lo que se dice y lo que se cuenta, y cada frase la lee una sola voz. Solo se ofrece para textos en español, también los traducidos.

- `dialogue.ts` separa los turnos de un párrafo por sus rayas y comillas, sin saber de quién son. La división depende solo del texto: que llegue quién habla no cambia las frases, y la lectura no se mueve.
- El servidor (`cast.py`) hace tres pasadas con Hermes: quién aparece en cada trozo, quién es quién una vez leído todo, y quién dice cada cosa, escena a escena y empezando por donde se lee. La respuesta se limita a los personajes que pueden estar ahí, y lo seguro que estaba el modelo de cada nombre es la probabilidad del peor de sus trozos. Por debajo de `SURE` se marca como dudoso.
- La app guarda el resultado en `casts`, una ficha por documento e idioma: personajes, quién dice cada turno, lo que corrige la persona (`fixed`, que manda sobre lo demás) y la voz de cada uno en cada motor. `cast.ts` viste el texto con ella (`dress`) y reparte las voces (`fill`): las que le van a su sexo y edad, y lo más distintas posible de las que se oyen más. Las ya repartidas no cambian.
- `casting.ts` recoge el análisis a medida que se hace, y guarda cómo va cada libro por separado: puede haber varios. Si el servidor se reinicia, se le manda lo que ya se sabía y sigue desde ahí; lo sabido cuenta en el porcentaje. Las descargas esperan a que acabe, y cualquier cambio de voces o de frases pasa por `follows`, que las pone al día.
- Las voces son las de los narradores de España, más graves o más agudas: se remuestrea su muestra de referencia (`~90`, `~110`…) y el motor clona el resultado. Las de `CAST`, en `voices.py`, conservan el acento medido; las que lo perdían no están.
- Con 88 intervenciones de *La Regenta* y *Fortunata y Jacinta* etiquetadas a mano, acierta 78 sin darle los personajes. Preguntar también a quién se dirige cada uno, o repasar la respuesta, no lo mejora y tarda el doble.

## Avisos de versiones nuevas

La app de Android no viene de una tienda, así que se cuida sola. Una vez al día, aunque esté cerrada, `Updates.java` lee `dl/app.json` en la web. Si hay una versión nueva, deja una notificación, una sola vez por versión. Al tocarla se abre la hoja con las novedades (`Update.tsx`), y su botón descarga el APK, comprueba su huella SHA-256 y se lo da al instalador de Android.

Para publicar una versión:

1. Sube el número en `app/package.json`, `app/package-lock.json`, `server/pyproject.toml`, `server/aedo_server/__init__.py` y `server/uv.lock`.
2. Cuenta lo nuevo en `app/novedades.json`. Si el número no coincide, la web no se prepara.
3. Ejecuta `build.sh`, `apk.sh` y `site.sh --no-build`, en ese orden: `app.json` lleva la huella del APK.

Para probar una actualización, `./gradlew assembleDebug -PaedoVersion=0.9.0` compila la misma app con otro número.

## Los libros del servidor

La app manda el libro ya leído: su ficha, su texto y, aparte, la portada y el PDF original (`shared.ts`). El servidor no abre documentos; solo comprueba que llega lo que espera (`shelf.py`) y lo guarda en `books/`, en una carpeta con la huella del texto. Por eso el mismo libro subido dos veces es uno solo. No aparece en la lista hasta que ha llegado entero.

Al abrir uno, su texto se copia al dispositivo y pasa a ser un documento más. El PDF original se queda en el servidor hasta que alguien pide verlo o descarga el audio (`originalOf`). `/api/info` lleva un número que cambia con cada libro que entra o sale, y la app solo vuelve a pedir la lista cuando cambia.

La ficha guarda qué dispositivo lo subió y, en una familia, quién era. Con eso el servidor dice a cada uno cuáles son suyos (`mine`), que son los que puede quitar; el administrador, todos. Al llegar al límite (`books_gb`) contesta **507**, y la app deja de subir los que faltan y lo dice una vez.

Quién sube está en `uploads`, `uploaders` (personas en una familia, dispositivos fuera de ella) y `uploads_day`, en `config.json`. `_sends` y `_left` (`app.py`) lo deciden, y `/api/info` se lo dice a cada uno en `library.upload`. Lo subido hoy se apunta en `uploads.json` con el dispositivo y la persona, y cuenta por cualquiera de los dos: así no vale decir que se es otro ni borrar y volver a subir. Al agotar el día también se contesta **507**, para que una app anterior pare; la de ahora ve `left` a cero y deja esos libros marcados (`sendAll`).

Un libro privado es otro libro, con un nombre al azar y, en `twin`, el que tendría para todos. Así, quien sube el mismo texto no puede saber por la respuesta que ya estaba. `_seen` (`app.py`) decide quién lo ve: el dispositivo que lo subió y los confirmados (`sure`) de su persona. Para los demás, y para el administrador, contesta **404**. `POST /api/library/{libro}` con `private` lo cambia y devuelve el nombre nuevo; la app se entera en los demás dispositivos por `twin` (`settle`, en `shared.ts`). En la app, `isPrivate` manda sobre lo que se enseña a la familia y sobre las notas. Con un servidor que no sepa de esto, un libro pedido solo para uno no se sube.

Las novedades llegan solas. `/api/info` da un sello (`changes`) y la app lo enseña en `/api/changes`, que no contesta hasta que algo cambia o pasan 25 segundos (`listen` en `speech.ts`). Solo pregunta con la app a la vista. No es SSE porque los túneles gratuitos de Cloudflare lo retienen. Con un servidor anterior, la app mira cada minuto.

## La familia y el administrador

- `use`, `owners` y `admins`, en `config.json`, dicen para quién es el servidor y quién lo administra: dispositivos (`owners`) o, en una familia, personas (`admins`), con sus dispositivos confirmados. `_settle` (`app.py`) pasa de uno a otro cuando el dispositivo dice de quién es, y al revés al dejar de ser una familia. `owns` y `manages` deciden quién toca qué, y lo que no se puede responde **409**: con 401 o 403 la app creería que la han desenlazado.
- El primer dispositivo que se enlaza con un código es del administrador. Una clave de `aedo-server token` no cuenta. Si el administrador se queda sin dispositivos no hereda nadie: se elige otro en el ordenador, que siempre lo es.
- `family.json` guarda las personas, qué dispositivo es de quién y lo que cada dispositivo enseña (`family.py`). El permiso vive en la app (`show`, en la ficha del servidor) y viaja ya aplicado: `POST /api/family/show` lleva todo lo que se enseña y sustituye lo anterior. El servidor no sabe lo que falta ni puede pedirlo. Sin `show`, la app pregunta (`AskShow`); vacío es que ya se ha contestado.
- Los motores son solo de `owns`. Los demás reciben las voces del que está puesto (`engine`), y `/api/speech` lee siempre con él; pueden despertarlo con `load`, pero no cambiarlo. Una frase con otro motor lo carga sin elegirlo (`keep`). `/v1` no tiene ese límite, porque sus claves se crean en el ordenador.
- Elegir a quien administra, o a una persona que ya tuvo un dispositivo, deja el nuevo sin confirmar. Lo confirma `POST /api/family/sure`, desde otro suyo confirmado o el administrador; mientras, `asks` lo cuenta en `/api/family`.
- Solo salen documentos con `form === 'book'`, sin `hidden` y que no sean privados en el servidor, y la hora de lectura se redondea (`family.ts`). Cambiar de persona, desconectar el servidor o dejar de ser una familia lo borra.

## Los temas

- El tono (papiro, claro, oscuro, noche o automático) sigue en `theme`. El tema es `look`, y los añadidos van en `looks`.
- Un tema da pocos colores para el día, para la noche o para los dos (`themes.ts`). De ahí salen la otra mitad, papiro y noche, y todas las variables de `styles.css`, corregidas hasta que el contraste es suficiente. Los colores de Aedo siguen escritos a mano en `styles.css`.
- Las variables ya calculadas se guardan en `aedo.look`, para que `index.html` las ponga antes de pintar nada.
- Al traer un tema se lee `colors.toml` de Omarchy, el JSON de T3 Code o el de Aedo. De un enlace de GitHub solo se descarga ese archivo.

## Las páginas

Un PDF tiene las suyas, y cada línea del texto sabe en cuál está. Un EPUB no tiene páginas: se cuenta una por cada 1700 caracteres (`pages.ts`), y la ficha lo dice con un «unas».

## La web

`scripts/home.mjs` escribe la portada en los dos idiomas y `scripts/guide.mjs`, la guía. La línea que recorre la portada la calcula `site/public/home.js` a partir de dónde cae cada parte de la página, así que se adapta sola si cambian los textos.

Un narrador lee la hoja, que lleva `data-say`. Si cambia ese texto hay que volver a grabarlo con `scripts/narrate.py`, que necesita un servidor de Aedo y faster-whisper para saber cuándo suena cada palabra. Una prueba avisa si no coinciden.

Las imágenes que salen al compartir la web son capturas de la portada. Si cambian el título o los narradores, repítelas con `node scripts/card.mjs`, después de `site.sh`.

## Motores

Cada motor se instala en su propio entorno, con versiones fijas (`registry.py`), porque las dependencias de un modelo rompen las de otro. Corre en un proceso aparte (`workers/`) que habla con el servidor por la entrada y la salida estándar. Así, si se queda sin memoria, el servidor sigue en pie.

Homero y Hesíodo son el mismo modelo, Qwen3-TTS, en dos tamaños. Los mueve [qwentts.cpp](https://github.com/ServeurpersoCom/qwentts.cpp) con Vulkan, que entienden las tarjetas de cualquier marca, o con Metal en los Mac. `vulkan.py` pregunta qué tarjetas hay y `registry.py` decide qué motor cabe.

La biblioteca la compila `scripts/voz.sh` en el flujo «Motor de voz». Para cambiar de versión:

1. Pon el nuevo `COMMIT` en `scripts/voz.sh`, o sube el número de `TAG` si solo cambia la compilación, y lanza el flujo a mano. Compila las tres bibliotecas.
2. Ejecuta `scripts/voz-descargar.sh <ejecución>`. Las deja en `site/public/dl/voz` y escribe sus tamaños y huellas.
3. Copia esos datos en `LIBRARIES`, dentro de `registry.py`, y publica la web **antes** que el servidor que las pide. Quien ya tenga el motor recibe la biblioteca nueva la próxima vez que lo cargue.

El flujo «Homero en Windows y Mac» instala el motor en equipos limpios y le hace decir unas frases (`scripts/homero-prueba.py`). El Mac de GitHub es virtual y su gráfica dice ser anterior al M1, así que `homero-m1.py` le devuelve lo que un Mac de verdad ya tiene. Para recorrer aquí el camino de otras marcas, quita a la tarjeta sus extensiones: `GGML_VK_DISABLE_COOPMAT=1 GGML_VK_DISABLE_COOPMAT2=1 GGML_VK_DISABLE_BFLOAT16=1`.

En una NVIDIA sin Vulkan, como dentro de WSL, el motor usa PyTorch. Ocupa cuatro veces más y va a la mitad de velocidad. `torch_packages` elige la compilación según el controlador, y `AEDO_TORCH=1` obliga a usarla al instalar.

Antes de hablar, `spoken.py` escribe con palabras lo que las voces leen mal: importes, abreviaturas, unidades, números romanos, años y palabras griegas.

Para añadir un motor, crea `workers/nuevo.py` con una clase que cargue el modelo y genere audio, y su entrada en `registry.py`.

## Enlace y seguridad

- `aedo-server pair` crea un código de un solo uso. La app lo cambia por una clave propia de ese dispositivo. El servidor solo guarda su huella SHA-256.
- La app no envía esa clave: firma con ella (`sign.ts` y `keys.py`, con el mismo ejemplo en las dos pruebas). La cabecera es `Aedo <id>.<hora>.<azar>.<firma>`, un HMAC-SHA256 del método, la ruta, la consulta, la hora y el azar. El servidor contesta con `X-Aedo-Proof`, que solo puede calcular quien conoce la clave. Admite dos minutos de diferencia de reloj; si es más, dice su hora y la app corrige. El cuerpo de la petición no va firmado: contra quien pueda alterarlo por el camino hace falta el cifrado de Tailscale o del túnel.
- La llave de la firma es la huella guardada en `config.json`. Quien lea ese archivo puede hacerse pasar por cualquier dispositivo, así que la carpeta de datos solo la abre su dueño.
- `Authorization: Bearer` sigue valiendo para otros programas y para las versiones viejas de la app. La app nueva no la usa con un servidor de Aedo, ni siquiera si es antiguo: pide actualizarlo.
- En Linux, el servicio se encierra con las opciones de systemd (`service.py`, `CAREFUL` y `SEALED`). Antes de escribir la unidad, `can_seal` prueba que el sistema las admite; si no, se queda sin encerrar y `doctor` lo dice. `AEDO_SEALED=0` lo desactiva. Los motores se instalan dentro de la carpeta de datos, que sí es escribible: las órdenes de terminal que los ejecutan, como `install`, van fuera del encierro.
- `vite.config.ts` pone en la página las reglas de qué puede cargar (CSP). Si añades un script o un estilo de fuera, no funcionará: es a propósito.
- La app guarda todas las direcciones del servidor. Cuando pierde el contacto, pregunta a todas a la vez y comprueba su identidad antes de enviar la clave (`server.ts`, `locate`).
- Una descarga es un encargo (`batch.py`): el móvil manda todas las frases, el servidor las prepara por detrás de lo que alguien esté escuchando y el móvil las recoge por paquetes. Pedir desde una frase confirma las anteriores, que se borran del ordenador. Si el servidor se reinicia, el móvil vuelve a pedir lo que le falta (`offline.ts`).
- Un navegador no deja que una página segura llame a una dirección `http` de casa. Por eso el servidor también sirve la app, y por eso la app de Android usa `http` por dentro.
- Descargar un enlace pasa por el servidor. `extract.py` rechaza las direcciones internas para que nadie use el servidor para curiosear en la red. Se presenta con un nombre de cliente propio: algunas webs rechazan a quien finge ser un navegador.

### Dependencias fijas

Todo lo que se descarga tiene versión y huella. Para ponerlo al día:

- **Servidor**: `scripts/dependencias.sh` actualiza `uv.lock` y copia las versiones a `pyproject.toml`, que es lo que usa `uv tool install`. Con `--fijar`, solo copia.
- **Motores**: las huellas y revisiones están en `registry.py`. `FROZEN` es la fecha límite de los paquetes de Python de los motores.
- **Túnel**: versión y huellas de cloudflared, en `share.py`.
- **uv**: la versión está en `site/public/install.sh` e `install.ps1`.

Después de cambiar algo de esto, instala cada motor desde cero en una carpeta de prueba (`AEDO_HOME`).

### Licencias de otros

`app/notices.ts` reúne al compilar los avisos de todo lo que la app lleva dentro y los deja en `licenses.json`, que se lee en **Acerca de Aedo**, **Licencias**. Si una dependencia no trae su licencia, la compilación falla. Lo que no viene de npm está en `app/licenses`: hay que actualizarlo a mano si cambian las bibliotecas de Android o el motor de voz. `server/LICENSE` y `server/LICENSE-EXCEPTIONS.md` son copias de los de la raíz, porque el paquete del servidor solo puede llevar archivos de su carpeta.

## La beta

`scripts/beta.sh N` prepara en `beta/` una aplicación y un servidor que viven junto a los normales: otro identificador de Android, otra orden (`aedo-server-beta`), otro puerto (7334) y otra carpeta. No avisa de versiones ni la ven los demás. Todo sale de `BETA` en `config.py` y de `VITE_BETA` en la app.

## Órdenes

```sh
cd app && npm install && npm run dev        # la app, en localhost:5273
./scripts/pruebas.sh                        # todas las pruebas; con --rapido, sin Safari ni Firefox
./scripts/build.sh                          # paquete del servidor, con la app dentro
./scripts/apk.sh                            # la app de Android
./scripts/site.sh                           # la web completa, en site/public
cd site && npx wrangler deploy              # publicar en aedo.fyi
```

La web está en Cloudflare (`site/wrangler.jsonc`), que envía los archivos de `site/public` con las cabeceras de `_headers`. `worker.js` solo atiende a los audios de la portada, porque Cloudflare no sabe enviar un trozo de un archivo. Para verla en este ordenador, `cd site && npx wrangler dev`.

La dirección antigua, `aedo-voz.vercel.app`, no se puede apagar: los servidores hasta la 0.10.0 buscan ahí las versiones nuevas sin seguir redirecciones, y quien usaba la app en el navegador tiene allí sus libros. `site/antigua` la convierte en un espejo de `aedo.fyi`; solo la portada y la guía llevan a la nueva. No hay que volver a publicarla con cada versión.

Las pruebas de navegador usan el Chrome del sistema y un servidor de voz simulado (`app/e2e/fake.ts`). `pruebas.sh` las repite en WebKit, el motor de Safari, y en Firefox, dentro de la imagen de Playwright, con podman.

Los flujos de GitHub solo se lanzan a mano, porque sus minutos son limitados y los de Mac cuentan por diez. Hacen falta para compilar el motor de voz para Windows y Mac y para probar los instaladores allí.

Con un móvil o un emulador conectado, `cd app/android && ./gradlew connectedDebugAndroidTest` comprueba que las descargas siguen con la app fuera de la pantalla y que los avisos de versiones nuevas funcionan. Instala una versión firmada con otra clave, así que no convive con la app publicada.

El APK se firma con `AEDO_KEYSTORE` y `AEDO_KEYSTORE_PASSWORD`. Hay que conservar esa clave: Android solo acepta actualizaciones firmadas con la misma.
