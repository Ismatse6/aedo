# Configura tu servidor de voz

El servidor es un programa pequeño que se queda en tu ordenador. Recibe una frase, la convierte en voz con tu tarjeta gráfica y se la devuelve a la app. Se instala con una sola orden y no necesitas saber de informática.

Los documentos se guardan en tu móvil. Al ordenador solo llegan las frases que vas a escuchar, la imagen de las páginas si es un escaneado y, si pides traducir un libro o dar voz a sus personajes, su texto.

## Qué necesitas

- Un ordenador con Linux, Windows 10 u 11, o macOS.
- Una tarjeta gráfica dedicada si quieres las voces más naturales: NVIDIA, AMD o Intel Arc. Sin ella usa el procesador y un motor más sencillo. Con AMD e Intel debería funcionar, pero todavía no se ha probado en ordenadores reales.
- Espacio en el disco: 3 GB para el motor más grande y menos de 1 GB para el más pequeño.

| Motor | Para qué equipo | Memoria gráfica | Disco | Cómo suena |
| --- | --- | --- | --- | --- |
| Homero | Tarjeta de 6 GB o más | 4,4 GB | 2,7 GB | El más natural, con narradores propios |
| Hesíodo | Tarjeta de 4 GB o más | 3,1 GB | 1,6 GB | Los mismos narradores, con menos matices |
| Kokoro | Cualquiera, también sin tarjeta gráfica | Ninguna | 0,8 GB | Claro y muy rápido, con menos expresión |

No tienes que elegir: el instalador mira tu equipo y propone el mejor que cabe.

Para [traducir](#traducir-un-libro) y para dar [una voz a cada personaje](#una-voz-para-cada-personaje) hacen falta otros motores. Son opcionales, y se instalan después desde la app:

| Motor | Para qué sirve | Para qué equipo | Memoria gráfica | Disco |
| --- | --- | --- | --- | --- |
| Hermes | Traduce y reconoce a los personajes | Tarjeta de 8 GB o más | 7,5 GB | 7,2 GB |
| Iris | Traduce, con menos soltura | Cualquiera | 2,5 GB | 2,1 GB |

## Instálalo

### Linux y macOS

Abre una terminal, pega esto y pulsa Intro. No uses `sudo`.

```
curl -fsSL https://aedo.fyi/install.sh | sh
```

### Windows

Abre el menú Inicio, escribe `PowerShell`, ábrelo, pega esto y pulsa Intro. No hace falta abrirlo como administrador.

```
irm https://aedo.fyi/install.ps1 | iex
```

### Qué hace el instalador

1. Descarga Python y el servidor en tu carpeta de usuario, sin tocar el resto del sistema.
2. Mira tu tarjeta gráfica y te propone un motor. Con Homero descarga unos 2,5 GB. Después le hace decir una frase: si tu equipo no puede con él, pone uno más ligero.
3. Deja el servidor en marcha y lo prepara para arrancar solo con el ordenador. En Windows y en Mac arranca cuando entras con tu usuario; en Linux, antes incluso de entrar.
4. Te enseña un código QR para enlazar el móvil.

## Enlaza el móvil

**En Android**, instala antes [la aplicación](https://aedo.fyi/dl/aedo.apk). Sigue leyendo con la pantalla apagada y abre documentos desde otras aplicaciones. Como no viene de Google Play, el móvil te pedirá permiso para instalarla.

1. Conecta el móvil a la misma wifi que el ordenador.
2. Abre la cámara, apunta al código QR de la pantalla y toca el enlace.
3. En Android, pulsa **Abrir en la aplicación** y confirma el servidor. En iPhone, Aedo se abre en el navegador ya conectado.

El código sirve una sola vez y caduca en 15 minutos. Para enlazar otro dispositivo, pide uno nuevo:

```
aedo-server pair
```

También puedes hacerlo desde un móvil ya enlazado: **Ajustes**, **Conexión y dispositivos**. Ahí mismo puedes quitar los que ya no uses.

El primer dispositivo que enlaces será el [administrador](#el-administrador), así que empieza por el tuyo.

En el propio ordenador no hace falta código: abre `http://localhost:7333` y pulsa **Usar este servidor**.

## Escucha fuera de casa

El servidor se queda en casa y tú escuchas desde donde quieras. Hay dos formas.

### Con Tailscale, la recomendada

Tailscale une tus dispositivos en una red privada. Es gratis para uso personal, la dirección no cambia nunca y nadie de fuera puede entrar.

1. Instala [Tailscale](https://tailscale.com/download) en el ordenador y en el móvil, y entra con la misma cuenta en los dos.
2. En el ordenador, ejecuta:

```
aedo-server share tailscale
```

3. Si te pide activar HTTPS, abre el enlace que te muestra, acéptalo y repite la orden.
4. Te propone **cerrar la entrada por la wifi**. Si ya tienes móviles enlazados, responde que no de momento.
5. Si el móvil **no estaba enlazado**, escanea el código que aparece. Si **ya lo estaba**, no lo escanees, porque saldría repetido: con el móvil en la wifi de casa y Tailscale encendido, abre Aedo y espera a que se conecte. Así aprende la dirección nueva.
6. Apaga la wifi del móvil y comprueba que Aedo sigue conectado. Cuando funcione en todos los móviles, cierra la entrada por la wifi con `aedo-server wifi off`. [Por qué conviene](#seguridad).

Desde entonces, cada móvil necesita Tailscale encendido, también en casa. Si un día no conecta, apágalo y vuelve a encenderlo.

**Para el móvil de otra persona**, no hace falta que entre con tu cuenta. En la [página de administración de Tailscale](https://login.tailscale.com/admin/machines), abre el menú de tu ordenador, elige **Share** y mándale el enlace. Con su propia cuenta, solo verá ese ordenador y no el resto de tus dispositivos.

Con esta dirección segura puedes además **instalar Aedo como una app en iPhone o en el ordenador**: en el menú del navegador, elige **Añadir a la pantalla de inicio**. Así funciona también sin conexión con lo que ya tengas guardado.

### Con un túnel, sin instalar nada en el móvil

```
aedo-server share tunnel
```

El servidor consigue una dirección pública de Cloudflare sin crear ninguna cuenta. Solo pueden usarla los dispositivos que hayas enlazado, pero cualquiera de internet puede llamar a esa puerta. Por eso te lo explica y te pide confirmación. Si puedes, usa Tailscale.

Tiene otra pega: **la dirección cambia cada vez que se reinicia el servidor**. La app aprende la nueva cuando vuelve a conectar desde casa. Si reinicias el ordenador mientras estás fuera, tendrás que esperar a volver.

Para dejar de compartirlo:

```
aedo-server share off
```

### Que el ordenador no se duerma

Mientras escuchas, el servidor evita que el ordenador se suspenda solo. Si haces una pausa de más de cinco minutos, vuelve a mandar la configuración de tu sistema. Un ordenador dormido no puede contestar, así que para escuchar fuera de casa **desactiva la suspensión automática**:

- **Windows**: **Configuración**, **Sistema**, **Inicio/apagado**. En «Suspender», elige **Nunca**. Solo la pantalla puede apagarse.
- **Linux**: en los ajustes de energía de tu escritorio, desactiva la suspensión automática.

Cuando pasa una hora sin que nadie escuche, el motor suelta la tarjeta gráfica y deja la memoria libre para juegos u otros programas. Al abrir un documento se vuelve a cargar, y tarda unos segundos. Puedes cambiar ese tiempo, o dejarlo siempre cargado:

```
aedo-server idle 20
aedo-server idle off
```

## Seguridad

Ningún programa es seguro del todo. Aedo reduce lo que alguien de fuera puede intentar y lo que conseguiría si encontrara un fallo.

### La forma más segura de usarlo

1. Instálalo en **Linux**, con el arranque automático que propone el instalador.
2. Usa [Tailscale](#con-tailscale-la-recomendada) y cierra la entrada por la wifi:

```
aedo-server share tailscale
aedo-server wifi off
```

3. No uses el túnel y **no abras ningún puerto en el router**. Aedo no lo necesita.
4. Comprueba cómo ha quedado con `aedo-server doctor`: el apartado **Seguridad** dice qué está abierto y cómo cerrarlo.

Para volver a entrar por la wifi, `aedo-server wifi on`.

### Qué hace Aedo

- **En Linux, el servidor funciona encerrado.** No ve tus documentos ni los demás programas, y solo puede escribir en su propia carpeta. Lo hace el arranque automático: si lo pones en marcha a mano con `aedo-server start`, no está encerrado.
- **La clave de cada dispositivo no viaja por la red.** El móvil firma con ella cada petición, y el servidor demuestra que es el tuyo. Otro ordenador que se haga pasar por él no la consigue.
- **Te avisa de los dispositivos nuevos.** Cuando se enlaza uno, el administrador ve en la app cuál es y quién lo invitó, y puede quitarlo ahí mismo.
- **Limita los intentos.** Los códigos caducan, sirven una vez y no se pueden adivinar probando. Por el túnel, los límites son más estrictos.
- **Comprueba lo que descarga.** Los motores, sus voces y el programa del túnel son siempre una versión concreta, revisada antes de publicarla.

### Hasta dónde llega

- **En Windows y en Mac el servidor no se encierra.** Si alguien encontrara un fallo, podría leer lo mismo que tu usuario.
- **Con la wifi abierta, la conexión no va cifrada.** Quien ya esté dentro de tu red podría ver lo que escuchas y, si mira justo mientras enlazas un móvil, copiar su clave. Con Tailscale no puede.
- **Si abres la app desde el navegador por la wifi**, la propia página también llega sin cifrar. La app de Android no tiene ese problema.
- **Quien pueda usar tu ordenador o tu móvil** puede usar también Aedo.
- **Las claves para otros programas**, las de `aedo-server token`, sí viajan con cada petición. Úsalas en el mismo ordenador o por Tailscale.

Si pierdes un móvil, quítalo en **Ajustes**, **Conexión y dispositivos**, o con `aedo-server devices --remove CÓDIGO`. Deja de entrar en el momento.

## Documentos escaneados y fotos

Si añades un PDF escaneado o una foto de una página, tu servidor reconoce el texto. La primera vez que lo hace el administrador se instala lo necesario, unos 500 MB. También puede instalarlo antes en **Ajustes**, **Motores de voz**. Después tarda pocos segundos por página. Funciona con el procesador, así que no hace falta tarjeta gráfica.

Para que salga bien, fotografía la página de frente, con buena luz y sin sombras. La letra manuscrita no se reconoce bien.

## Libros gratis

En **Añadir**, **Buscar libros gratis** encuentra clásicos en [Project Gutenberg](https://www.gutenberg.org), por título o autor y en el idioma que elijas. Toca uno y se añade a tu biblioteca, sin el texto legal que lleva cada archivo.

La app de Android los descarga sola. En un navegador, los trae tu servidor.

Son de dominio público en Estados Unidos. En España y en otros países, los de autores muertos hace menos tiempo pueden tener todavía derechos: compruébalo antes de descargarlos.

## Si el servidor está apagado

Aedo sigue con la voz de tu móvil o de tu ordenador, desde la misma frase, y vuelve a tu narrador cuando el servidor responde. Puedes elegir esa voz, o quitarla, en **Voz**, en **Voz de reserva**.

## Quién usa el servidor

Al enlazar el primer dispositivo, Aedo te pregunta para quién es el servidor. Si ya lo usabas, lo pregunta al actualizar. Lo puedes cambiar después en **Ajustes**, **Quién lo usa**.

| Para quién | Qué se comparte | Quién enlaza dispositivos |
| --- | --- | --- |
| **Personal** | Los libros que se suban y las notas que se abran, con cualquiera que esté enlazado | Cualquiera |
| **Familiar** | Lo mismo, y además lo que cada uno quiera enseñar de lo que lee | Cualquiera |
| **Anónimo** | Nada. Cada uno tiene la voz, y no ve qué otros dispositivos hay | Solo el administrador |

### El administrador

Es quien puede instalar, activar y quitar los motores, liberar la tarjeta gráfica y pausar los trabajos, decir para quién es el servidor, quién sube libros y cuánto pueden ocupar, elegir cómo se ve su biblioteca, quitar libros o dispositivos de cualquiera y, en una familia, cambiar el nombre a los demás o quitarlos. Los demás escuchan con el motor que esté activo y eligen entre sus voces.

**En una familia, administra una persona.** La primera es quien usa el dispositivo que se enlazó primero, y administra desde todos los suyos. Para que otra también pueda, toca su nombre en **Familia** y, en su menú, pulsa **Hacer administrador**. El permiso se queda con ella: si le das a alguien tu móvil viejo y elige su nombre, no administra nada. Que alguien elija el tuyo tampoco le sirve hasta que lo confirmes.

**En los demás servidores no hay nombres**, así que administra un dispositivo: el primero que se enlazó y los que tú añadas en **Ajustes**, **Conexión y dispositivos**, **Dispositivos**.

En la pestaña **Familia** todos ven quién administra.

**El propio ordenador puede siempre**: abre allí `http://localhost:7333`. Sirve también para recuperar el permiso si te quedas sin él. Con una orden, en una familia cuenta la persona que usa ese dispositivo:

```
aedo-server devices
aedo-server devices --admin CÓDIGO
```

## La familia

En un servidor familiar, cada dispositivo pregunta **¿Quién eres?** al enlazarlo, y también si ya estaba enlazado cuando el servidor pasó a ser familiar. Hay que contestar para seguir. Eliges tu nombre de la lista o te añades. La pestaña **Familia** reúne a todos, y al tocar a alguien se abre su perfil.

**Al empezar, nadie enseña nada más que su nombre.** Después de decir quién eres, Aedo te pregunta qué quieres enseñar. Lo cambias cuando quieras en esa pestaña, y cada dispositivo lleva lo suyo:

- **Lo que estoy leyendo**: el título, por dónde vas y qué día lo abriste.
- **Mis libros**: la lista con título y autor, y cuáles son favoritos o has terminado.

Si en el perfil de alguien falta lo que está leyendo, es que no lo ha encendido en el dispositivo donde lee.

Quién ve una nota lo eliges al escribirla: **Solo yo** o **La familia**. En **Al escribir una nota** dices cuál de las dos sale marcada. [Más sobre las notas](#las-notas-y-quién-las-lee).

Solo cuentan los libros. Los demás documentos no se enseñan nunca. Si hay un libro que prefieres guardarte, abre su menú y pulsa **No enseñar a la familia**. Con **Ver cómo te ven** compruebas tu perfil tal como lo ven los demás.

Lo que apagas se borra del servidor. Nadie puede encenderlo por ti, ni siquiera el administrador. Elegir el nombre de otra persona tampoco descubre nada suyo que no esté ya a la vista: sus [libros privados](#libros-que-solo-ves-tú) siguen ocultos hasta que lo confirme.

Todos los que están en la familia se fían unos de otros: no hay contraseñas, y cualquiera puede tocar un nombre que no es el suyo. Con él vería lo mismo que ya ve, y podría firmar notas. Si no te fías de quien está enlazado, usa el servidor en modo anónimo.

## Los libros de toda la casa

El servidor puede guardar libros para todos los que lo usan. En **Biblioteca** hay dos pestañas: **Mis libros**, los de tu dispositivo, y otra con el nombre del servidor, los de todos.

**Para subir libros**, abre la pestaña del servidor y pulsa **Subir libros**. Puedes elegir entre los que ya tienes o buscar archivos en el dispositivo. También está en el menú de cada libro. Si quieres que se suba todo lo que añadas, enciende **Subir también** en la ventana de **Añadir**.

**Para escuchar uno**, tócalo. Desde ese momento está también en tus libros. Cada persona tiene su propio punto de lectura, su voz y sus favoritos. Nadie ve los de los demás, salvo lo que alguien enseñe a [la familia](#la-familia). Si descargas el audio, se descarga solo en tu dispositivo.

Un libro recién subido aparece al momento en los demás, sin cerrar ni volver a abrir la app. Los libros subidos los ve cualquier dispositivo enlazado, menos los que alguien [sube solo para sí](#libros-que-solo-ves-tú), y puede quitarlos quien los subió o el [administrador](#el-administrador). Los que se subieron con una versión anterior a esta, solo el administrador. Quien ya haya abierto uno lo conserva. En un servidor anónimo esta pestaña no aparece. En el ordenador ocupan lo mismo que el archivo o menos: una novela, alrededor de 1 MB.

Entre todos pueden ocupar 100 GB. El administrador ve cuánto llevan y cambia ese límite en **Ajustes**, **Libros del servidor**, o con `aedo-server books --limit 250`. Si se llega al límite no entran más, pero no se borra ninguno. Aparte de eso, siempre queda libre al menos 1 GB en el disco.

### Quién sube libros

Al empezar, cualquiera puede subir los que quiera. El administrador lo cambia en **Ajustes**, **Libros del servidor**:

- **Quién puede subir libros**: **Todos** o **Quien yo elija**. Al elegir, se empieza con todos encendidos y apagas a quien quieras. Quien se una después no puede subir hasta que lo enciendas.
- **Límite al día**: cuántos libros puede subir cada persona, o cada dispositivo si el servidor no es familiar. También con `aedo-server books --day 5`, y `--day 0` lo quita.

El día cambia a medianoche, en la hora del ordenador del servidor. Quitar un libro no devuelve la subida. Los que no quepan hoy se quedan esperando y se suben solos otro día, con la app abierta. El administrador no tiene límite, y a quien no puede subir no le salen los botones para hacerlo.

### Libros que solo ves tú

En un servidor familiar, al subir un libro eliges quién lo ve: **Todos** o **Solo yo**. Con **Subir también** encendido, la elección sirve para todo lo que añadas. Después puedes cambiarlo en el menú del libro, con **Que lo vean todos** o **Que solo lo vea yo**.

Un libro privado aparece en tus dispositivos con un candado. Los demás no saben que existe: no está en su lista, ni en tu perfil, y no lleva notas abiertas. Si otra persona sube el mismo, tampoco se entera de que ya estaba. Quien lo abrió cuando era de todos conserva su copia.

**Un dispositivo nuevo hay que confirmarlo.** El primero con el que alguien dice quién es vale sin más. Si otro elige después el mismo nombre, no ve los libros privados hasta que alguien lo confirma en la pestaña **Familia**, desde un dispositivo suyo ya confirmado o desde uno del administrador. Un punto amarillo avisa de que hay algo pendiente.

El administrador ve en **Ajustes**, **Libros del servidor**, cuántos libros privados hay, lo que ocupan y de quién son, y puede quitar uno si falta sitio. La app no le dice cuáles son. Pero los libros no van cifrados: quien pueda abrir los archivos del ordenador del servidor puede leerlos.

### Cómo se ve

En **Biblioteca**, el botón **Cómo se ve** está junto a los filtros. Con él eliges cómo se ven tus libros: con portadas, con portadas pequeñas o en una lista. También cómo se agrupan (por autor, género, tipo, década, progreso, etiquetas o idioma) y cómo se ordenan. Ahí mismo puedes ocultar **Seguir escuchando** y las sugerencias.

La biblioteca del servidor se ve igual para todos, y la elige el administrador con ese mismo botón, en la pestaña del servidor. Los demás pueden cambiar el orden mientras miran.

## Las notas y quién las lee

Lo que escribes en un libro se queda en tu dispositivo y solo lo ves tú, aunque el libro sea de los de toda la casa. Los demás tampoco ven tus marcapáginas.

Si el libro está en el servidor, cada nota tiene un interruptor, **Que puedan leerla los demás**. Al encenderlo, esa nota se guarda en el servidor con tu nombre, y la ve quien abra el mismo libro desde allí. Al apagarlo, o al borrar la nota, se retira.

En un servidor familiar eliges entre **Solo yo** y **La familia**, y la nota va firmada con tu nombre de la familia. Dónde la leen depende del libro:

| El libro | Quién puede leer la nota |
| --- | --- |
| Está en el servidor | La familia, dentro del libro y en tu perfil |
| No está, pero enseñas **Mis libros** | La familia, en tu perfil |
| No está, y no enseñas tus libros | Solo tú: no hay nada que elegir |

Escribir una nota nunca sube el libro. Si lo subes después, sus notas para la familia van con él. En un servidor anónimo no hay notas abiertas.

Las demás solo están en tu dispositivo, salvo que [sincronices varios](#sincroniza-tus-dispositivos). Para guardar las de un libro, abre sus **Notas** y pulsa **Pasar a Word**. Para guardarlas todas, haz una [copia de seguridad](#copia-de-seguridad).

Si no aparece el interruptor, [actualiza el servidor](#actualizar-y-desinstalar).

## Sincroniza tus dispositivos

Empieza un libro en el móvil y síguelo en la tableta. Por dónde vas, los libros terminados, los marcapáginas y las notas pasan de un dispositivo tuyo a otro a través de tu servidor. Los libros y el audio no viajan: añade el libro en cada dispositivo, o [súbelo al servidor](#los-libros-de-toda-la-casa). Aedo sabe que es el mismo porque su texto es igual.

Está desactivado hasta que lo enciendes, en cada dispositivo:

1. En el primero, abre **Ajustes**, **Sincronización** y activa **Sincronizar este dispositivo**.
2. En el segundo, haz lo mismo. Si el servidor es personal, elige cuál es el tuyo.
3. Acepta el segundo desde el primero. En un servidor familiar se sincronizan los dispositivos que ya están [confirmados](#la-familia) como tuyos.

- Si has leído el mismo libro en dos sitios, vale lo último. Aedo te avisa de que sigues por donde ibas en el otro, y puedes volver a donde estabas.
- Las notas y los marcapáginas de todos se juntan. Lo que borras en uno se borra en los demás. Lo que borres en un dispositivo mientras tiene la sincronización desactivada volverá al activarla de nuevo.
- Si estás sin conexión, se pone al día cuando vuelve el servidor.

**Para esto, las notas que solo lees tú también se guardan en el servidor, sin cifrar.** En Aedo nadie más las ve, pero quien pueda abrir los archivos de ese ordenador podría leerlas. Cuando el último dispositivo deja de sincronizarse o se desenlaza, se borran.

En un servidor anónimo no hay sincronización.

## Copia de seguridad

Tus libros, tus notas y por dónde vas están en tu dispositivo. Si lo pierdes o lo cambias, se van con él, aunque uses un servidor. Para no perderlos, guarda una copia:

1. Abre **Ajustes**, **Libros y descargas** y pulsa **Guardar una copia**. Es un solo archivo, que queda en tus descargas.
2. Llévalo a otro sitio: otro ordenador, un disco o tu nube.
3. Para recuperarla, también en otro dispositivo, pulsa **Recuperar una copia** en el mismo sitio y elige el archivo.

La copia lleva los libros con su portada y el PDF original, las notas, los marcapáginas, las traducciones, los personajes y los ajustes. No lleva el audio descargado ni la conexión con tu servidor: en un dispositivo nuevo, [enlázalo](#enlaza-el-móvil) otra vez.

Recuperarla no borra nada. De los libros que ya tienes solo se añade lo que les falte, y se sigue por el punto más reciente. Las notas que habías borrado después de hacer la copia vuelven. Las que los demás podían leer también, pero cerradas: si quieres, ábrelas otra vez.

**El archivo no va cifrado.** Quien lo abra puede leer tus notas y tus libros, también los privados.

## Traducir un libro

Abre el libro y pulsa **Traducir**, arriba. Elige el idioma y sigue leyendo: el servidor traduce por delante de ti, y la voz pasa a una de ese idioma. Con el mismo botón vuelves al original, en la misma frase. Tus notas y marcapáginas valen para los dos.

La primera vez, quien administra el servidor tiene que instalar **Hermes** o **Iris** en **Ajustes**, **Motores de voz**, en el apartado **Traducción y personajes**. Con una tarjeta de 8 GB convienen los dos: Hermes traduce mejor, pero no cabe junto a la voz, e Iris sí.

Para descargar el audio de una traducción, antes se traduce el libro entero. Una traducción hecha por un ordenador tiene errores: si una frase suena rara, mírala en el original.

## Una voz para cada personaje

En una novela en español, también si es traducida, el servidor averigua quién dice cada cosa y cada personaje habla con su voz. Hace falta **Hermes**.

1. Con el libro abierto, pulsa las **máscaras**, junto al botón de la voz, y después **Analizar personajes**. Un anillo enseña cómo va. Puedes cerrar la app: el análisis sigue.
2. Cuando conoce a los personajes, les reparte las voces. Cámbiaselas ahí mismo, o apaga **Leer con las voces de los personajes** para volver a un solo narrador.
3. Donde no está claro quién habla hay una marca en el texto. Tócala para corregirlo.

No acierta siempre: en nuestras pruebas con novelas del siglo XIX, atribuyó bien casi nueve de cada diez intervenciones.

## Cuánto cabe en la tarjeta gráfica

En **Ajustes**, **Tarjeta gráfica**, ves qué ocupa su memoria: la voz, el motor que traduce, los demás programas y lo que queda libre. También los trabajos en marcha y lo que les falta. Lo ve cualquier dispositivo enlazado, sin los títulos de los demás.

- **La voz se carga una sola vez**, aunque escuchen varias personas.
- **Hermes e Iris solo la ocupan mientras trabajan.** La sueltan al terminar o cuando vuelves al original.
- **Antes de empezar**, la app te dice lo que ocupará y lo que tardará. Los primeros tiempos son aproximados y se afinan con el uso.
- **Si no cabe**, eliges: trabajar por turnos con la voz, esperar a que haya sitio o, para traducir, usar Iris.

El administrador puede además **Liberar** la voz y **Pausar trabajos**: las traducciones, los análisis y las descargas esperan hasta que los reanude, también si el servidor se reinicia. Quien está escuchando no lo nota.

## Audio para un viaje

Lo normal es escuchar con conexión: el servidor lee según avanzas. Para un avión o una carretera sin cobertura, descarga antes el audio:

1. Abre el menú del libro y elige **Descargar audio**.
2. Elige unas **horas** desde donde vas, unos **capítulos** o **todo**.
3. Pulsa **Descargar**. El servidor prepara el audio y Aedo lo va guardando. En la app de Android puedes salir de Aedo o apagar la pantalla. Si la cierras del todo, el servidor sigue y lo recoges al volver a abrirla.

Cuando pone **Descargado**, ya no hacen falta ni el servidor ni la conexión. El audio ocupa unos 30 MB por hora. Lo que tarda depende de la tarjeta gráfica y del motor: en un portátil con una RTX 4060, Homero prepara unas dos horas de audio por cada hora. Déjalo hecho la noche antes.

Con el audio de todo el libro descargado puedes llevártelo a otra app. En el menú del libro, elige **Exportar el audio** y el formato:

- **M4B**: un audiolibro con sus capítulos y su portada, para Apple Books y otras apps de audiolibros. Se prepara en tu dispositivo y tarda unos minutos.
- **MP3**: lo abre cualquier reproductor, y está listo enseguida.

Si Aedo te dice que el servidor es de una versión anterior, [actualízalo](#actualizar-y-desinstalar): los servidores antiguos solo preparan audio mientras la app está abierta.

## Un ordenador con Linux y Windows

Cada sistema necesita su propio servidor, porque solo uno está encendido a la vez. Instálalo en los dos y enlaza el móvil con ambos. La app busca cuál responde y cambia sola, con la misma voz y el mismo punto de lectura.

## Si algo no funciona

Empieza siempre por aquí. Esta orden revisa la tarjeta gráfica, los motores, el puerto y el acceso desde fuera, y te dice qué hacer:

```
aedo-server doctor
```

### El móvil no conecta

- Comprueba que los dos están en la misma wifi. Algunas redes de invitados no dejan que los dispositivos se vean entre sí.
- Si cerraste la entrada por la wifi, el móvil necesita Tailscale encendido, también en casa. Si ya lo está, apágalo y vuelve a encenderlo. Para abrirla otra vez: `aedo-server wifi on`.
- Si la app dice que el servidor es de una versión anterior, [actualízalo](#actualizar-y-desinstalar).
- Lo más habitual es el cortafuegos del ordenador. `aedo-server doctor` te da la orden exacta para abrir el puerto. Suele ser una de estas:

```
sudo ufw allow 7333/tcp
```

```
sudo firewall-cmd --permanent --add-port=7333/tcp && sudo firewall-cmd --reload
```

En Windows, abre PowerShell como administrador y pega:

```
New-NetFirewallRule -DisplayName "Aedo" -Direction Inbound -Protocol TCP -LocalPort 7333 -Action Allow -Profile Private,Domain
```

- Si tu red de Windows está marcada como pública, cámbiala a privada en **Configuración**, **Red e Internet**.

### «No se encuentra aedo-server»

Cierra la terminal y abre otra: la orden se añade al abrirla.

### El motor no arranca

- Actualiza el controlador de la tarjeta y reinicia. En Linux, con una AMD o una Intel, comprueba que está instalado `mesa-vulkan-drivers` (en Arch, `vulkan-radeon` o `vulkan-intel`).
- Cierra los juegos y programas que ocupen la tarjeta gráfica. En la app, **Ajustes**, **Tarjeta gráfica** muestra qué ocupa la memoria.
- Si es Aedo quien estorba a un juego, abre **Ajustes**, **Tarjeta gráfica**, enciende **Pausar trabajos** y pulsa **Liberar** junto a la voz, cuando no esté leyendo.
- Prueba con Hesíodo o Kokoro, que piden menos.
- El registro de cada motor está en la carpeta que indica `aedo-server doctor`.

### La voz se corta

El servidor prepara varias frases por adelantado. Si aun así se corta, el motor no llega a tiempo en ese equipo: activa uno más ligero en **Ajustes**, **Motores de voz**. También puedes [descargar el audio](#audio-para-un-viaje) antes de escucharlo.

## Todas las órdenes

| Orden | Qué hace |
| --- | --- |
| `aedo-server setup` | Instala el motor adecuado, arranca y muestra el QR |
| `aedo-server pair` | Muestra otro código para enlazar un dispositivo |
| `aedo-server status` | Dice si está en marcha y en qué direcciones |
| `aedo-server doctor` | Busca problemas y propone soluciones |
| `aedo-server share` | Activa el acceso desde fuera: `tailscale`, `tunnel` u `off` |
| `aedo-server wifi` | Abre o cierra la entrada por la red de casa: `on` u `off` |
| `aedo-server update` | Instala la versión nueva; con `--check`, solo mira si la hay; con `--notices off`, deja de avisar |
| `aedo-server engines` | Lista los motores |
| `aedo-server install kokoro` | Instala otro motor: `qwen`, `qwen-small`, `kokoro`, `hermes` o `iris` |
| `aedo-server devices` | Lista los dispositivos enlazados; con `--remove` y su código, quita uno; con `--admin`, lo hace administrador, o deja de serlo (en una familia, a la persona que lo usa) |
| `aedo-server books` | Lo que ocupan los libros subidos; con `--limit` y un número, lo máximo en GB; con `--day`, cuántos puede subir cada uno al día |
| `aedo-server use` | Para quién es el servidor: `personal`, `family` (familiar) o `anonymous` (anónimo) |
| `aedo-server token` | Crea una clave para usar el servidor desde otro programa |
| `aedo-server service` | Arranque automático: `install`, `uninstall`, `restart` o `stop` |
| `aedo-server idle` | Minutos sin uso antes de soltar la tarjeta gráfica, u `off` |
| `aedo-server start` | Lo arranca a mano en esta terminal |
| `aedo-server uninstall` | Borra los motores, los ajustes, los dispositivos y los libros subidos |

## Actualizar y desinstalar

Cuando hay una versión nueva del servidor, el administrador ve un aviso en la app. No se instala nada solo. En el ordenador del servidor, ejecuta:

```
aedo-server update
```

Si tu versión es anterior a la 0.10.0 y no conoce esa orden, repite la de instalación. Los motores, los libros subidos y los dispositivos enlazados se conservan.

La app de Android te avisa con una notificación cuando hay una versión nueva. Tócala y pulsa **Actualizar**: se instala encima, sin perder nada. La primera vez, el móvil te pedirá permiso para que Aedo pueda instalar aplicaciones. Los avisos se quitan en **Ajustes**, **Acerca de Aedo**.

Para quitarlo todo:

```
aedo-server uninstall
uv tool uninstall aedo-server
```

## Úsalo desde otros programas

El servidor también entiende el formato de la API de voz de OpenAI, así que sirve para otras aplicaciones. Crea una clave con `aedo-server token` y pide el audio:

```
curl http://localhost:7333/v1/audio/speech \
  -H "Authorization: Bearer TU_CLAVE" \
  -H "Content-Type: application/json" \
  -d '{"model": "qwen", "voice": "demodoco", "input": "Háblame, Musa."}' \
  -o musa.mp3
```

Los formatos posibles son `mp3`, `wav`, `opus` y `flac`. La lista de voces está en `/v1/audio/voices`.

Y al revés: si ya tienes un servidor compatible con OpenAI, como Kokoro-FastAPI, LocalAI o Speaches, puedes conectarlo a la app desde **Conectar un servidor**, en **Usar otro servidor compatible con OpenAI**.

## Privacidad

- No hay cuentas ni publicidad, y Aedo no registra qué lees ni qué haces. Solo contamos cuántas descargas y cuántas consultas de versión llegan cada día, sin guardar de quién son.
- Los documentos y el audio guardado se quedan en tu móvil. Los libros que subas a tu servidor los ve cualquiera que esté enlazado a él, menos los que subas solo para ti.
- Tus notas también se quedan en tu dispositivo. Al servidor solo van las que dejes leer a los demás y, si activas la sincronización, todas, junto con tus marcapáginas y por dónde vas. Puedes hacer que las nuevas nazcan abiertas a tu familia, y cambiarlo en cada una.
- En un servidor familiar, lo que lees y la lista de tus libros solo llegan al servidor si lo enciendes tú, en tu dispositivo. Al apagarlo, se borran.
- Si pides traducir un libro o dar voz a sus personajes, su texto va a tu servidor. Lo tiene en la memoria mientras trabaja y no lo guarda en el disco.
- Las páginas escaneadas y las fotos viajan a tu ordenador, que reconoce su texto y no guarda la imagen.
- El título, el autor y a veces el ISBN de tus libros se envían a [Open Library](https://openlibrary.org), un catálogo público, para saber su año y su género, traer su portada y sugerirte otros en el idioma de la app. Nunca se envía el texto, ni nada de los documentos que no son libros. Se apaga en **Ajustes**, **Libros y descargas**.
- En Android, **Buscar libros en este dispositivo** necesita permiso para ver todos tus archivos. Aedo solo abre PDF y EPUB, y solo cuando le pides que busque. Sin ese permiso, lo demás funciona igual.
- La app de Android mira una vez al día en esta web si hay una versión nueva. No envía nada sobre ti ni sobre lo que lees.
- El servidor también mira una vez al día en esta web si hay una versión nueva, sin enviar nada sobre ti. Se apaga con `aedo-server update --notices off`.
- El servidor no guarda el texto ni el audio de lo que escuchas, salvo los libros que alguien haya subido, las notas abiertas, lo que cada uno enseñe a su familia y lo que sincronice entre sus dispositivos. El audio de una descarga espera en el ordenador solo hasta que el móvil lo recoge, y tres días como mucho.
- Cada dispositivo tiene su propia clave, que no viaja por la red al usarla. Puedes anularla cuando quieras.
- La voz de reserva es la de tu móvil o tu navegador. Algunas de esas voces funcionan por internet: la frase va entonces a quien las ofrece, como Google. Aedo elige antes las que funcionan sin conexión.
- Cuando buscas libros gratis, lo que escribes y el libro que eliges se envían a [Project Gutenberg](https://www.gutenberg.org/policy/privacy_policy.html). Solo al pulsar **Buscar** o al añadir uno.
- Cuando añades un enlace, tu servidor visita esa página. Cuando importas un tema, la app lo descarga de la dirección que pegues, casi siempre de GitHub.
- Al instalar, tu ordenador descarga los programas y las voces de GitHub, Hugging Face, PyPI, Astral y esta web. Después, leer no necesita internet.
- Esta web está alojada en Cloudflare. Como en cualquier web, quien la aloja ve la dirección de internet de quien la visita. Aedo no pone cookies ni cuenta visitas.
- En la red de casa, la conexión no va cifrada. Con Tailscale o el túnel, sí. El túnel pasa por Cloudflare, que podría ver lo que circula por él. [Más sobre la seguridad](#seguridad).
