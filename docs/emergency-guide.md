# دليل الطوارئ — اليسير (صفحة واحدة، تُطبع وتوضع قرب الخادم)

**أين النسخ الاحتياطية؟**
- **Google Drive:** المجلد `C:\Alyassir-Sauvegardes` (أو المجلد الذي اخترته)، ويرفعه تطبيق Google Drive وحده.
  - نسخة كل ساعة أثناء الدوام، تُحفظ 30 يومًا.
  - نسخة يومية، تُحفظ 6 أشهر في مجلد لكل شهر.
- **مفتاح USB:** في المجلد `Alyassir` على المفتاح. إن كان المفتاح يبقى في الخادم فنسخة كل يوم عمل، وإلا فنسخة كل شهر، يوم أول جمعة.
- **مرة واحدة بعد التثبيت:** افتح Google Drive، ثم «الإعدادات»، ثم «مجلدات من حاسوبي»، وأضف المجلد.
- **رقم قفل النسخ** (30 رقمًا): على ورقتين في مكانين بعيدين عن الخادم. **دونه لا تُفتح النسخ على حاسوب جديد.**
- **احفظ آخر مثبّت** (`Alyassir-Setup.exe`) على المفتاح: المثبّتات القديمة لا تفتح النسخ المقفلة.
- **احمِ حساب Google** بالتحقق بخطوتين.

## 1. الخادم معطّل: «استعادة كخادم» (حوالي ساعة)
1. **أبقِ الخادم القديم مطفأً.** لا يعمل خادمان معًا أبدًا.
2. على حاسوب آخر (Windows 11، 64-bit): شغّل `Alyassir-Setup.exe` كمسؤول.
3. اختر «**استعادة كخادم**».
4. اختر ملف النسخة الأحدث (ينتهي بـ`.dump.enc`، أو `.dump` إن كانت قديمة):
   - من Google Drive: `hourly` لنسخ كل ساعة، أو مجلد الشهر للنسخ اليومية.
   - أو من مفتاح USB.
   - دع الملف `.sha256` بجانبه.
   - يطلب المثبّت **الرقم المكتوب في الورقة**: اكتبه كما هو، والخطوط بين الأرقام غير ضرورية.
5. احتفظ بـ**العنوان** و**البصمة** اللذين يظهران في النهاية.
6. يدخل المدير **بكلمة مروره القديمة**، وكذلك الموظفون.
7. **على كل حاسوب مستخدم:** في شاشة الدخول اضغط «إعداد الاتصال بالخادم»، واكتب العنوان الجديد، وقارن البصمة حرفًا بحرف، ثم احفظ.
8. في شاشة «النسخ الاحتياطية»: تأكد أن نسخة جديدة أُخذت وأن النسخ «مقفلة» (الرقم نفسه)، ثم اختر مفتاح USB الذي يبقى في الخادم.

## 2. استعادة نسخة سابقة (الخادم يعمل)
- خطأ كبير في البيانات؟ المدير يفتح «النسخ الاحتياطية»، ويختار النسخة، ثم «استعادة»، ويكتب كلمة مروره.
- يأخذ البرنامج **نسخة أمان** من الوضع الحالي قبل الاستعادة، وتظهر في القائمة باسم «نسخة أمان قبل استعادة».
- بعد الاستعادة يدخل الجميع من جديد.

## 3. أثناء العطل: الوصولات الورقية
- استعمل **دفتر الوصولات الورقية المرقمة مسبقًا**. اكتب الرقم والتاريخ والعميل والمبلغ، واحتفظ بالنسخة.
- بعد عودة الخادم أدخل كل عملية، واكتب رقم الوصل في خانة «**رقم الوصل الورقي**».

## 4. «تعذّر الوصول إلى الخادم» بعد إعادة تشغيل الحواسيب
- السبب الغالب: أعطى الراوتر حاسوب الخادم رقمًا جديدًا. يبحث كل حاسوب وحده عن الخادم في عناوينه الأخرى: انتظر نصف دقيقة ثم أعد المحاولة.
- إن بقيت الرسالة: في شاشة الدخول اضغط «إعداد الاتصال بالخادم»، واكتب **اسم حاسوب الخادم** (مثل `PC-SERVEUR:4100`) بدل الرقم، فالاسم لا يتغير. على حاسوب الخادم نفسه اكتب `127.0.0.1`. البصمة تبقى نفسها.
- للوقاية: اطلب من تقني الشبكة «حجز عنوان ثابت» (DHCP Reservation) لحاسوب الخادم في الراوتر.

## 5. إطفاء الخادم إطفاءً صحيحًا
- من Windows: «ابدأ»، ثم «الطاقة»، ثم «إيقاف التشغيل». **لا تنزع الكهرباء** والحاسوب يعمل.
- عند الإقلاع يعود الخادم وقاعدة البيانات وحدهما، وتؤخذ النسخة اليومية الفائتة تلقائيًا.

## 6. شريط أحمر: ساعة حاسوب الخادم
- التسجيل متوقف حتى لا تُكتب تواريخ خاطئة. القراءة تعمل.
- **الساعة خاطئة؟** على حاسوب الخادم: «إعدادات ويندوز»، ثم «الوقت واللغة»، ثم «التاريخ والوقت». صحّح التاريخ والساعة والمنطقة الزمنية (الدار البيضاء). يعود العمل وحده خلال دقيقة.
- **الساعة صحيحة؟** (مثلًا بعد عطلة أطول من 7 أيام) المدير يضغط «الوقت صحيح» ويكتب كلمة مروره.

## 7. تحديث لم ينجح
- **«عاد البرنامج السابق»:** تابعوا العمل عاديًا، ثم أرسل صورة الشاشة إلى الدعم.
- **انقطعت الكهرباء وسط التحديث، أو الخادم لا يجيب:** أعد تشغيل الحاسوب، ثم شغّل **المثبّت نفسه** من جديد. لا تحذف أي ملف.

---

# Guide d'urgence — Alyassir (une page, à imprimer et garder près du serveur)

**Où sont les sauvegardes ?**
- **Google Drive :** le dossier `C:\Alyassir-Sauvegardes` (ou celui choisi), envoyé tout seul par l'application Google Drive.
  - Une sauvegarde chaque heure pendant les horaires, gardée 30 jours.
  - Une sauvegarde quotidienne, gardée 6 mois, dans un dossier par mois.
- **Clé USB :** dans le dossier `Alyassir` de la clé. Si la clé reste sur le serveur, une copie chaque jour de travail ; sinon une copie chaque mois, le premier vendredi.
- **Une seule fois après l'installation :** ouvrez Google Drive, puis « Paramètres », puis « Dossiers de mon ordinateur », et ajoutez le dossier.
- **Code des sauvegardes** (30 chiffres) : sur deux feuilles, dans deux endroits éloignés du serveur. **Sans lui, les sauvegardes ne s'ouvrent pas sur un nouvel ordinateur.**
- **Gardez le dernier programme d'installation** (`Alyassir-Setup.exe`) sur la clé : les anciens n'ouvrent pas les sauvegardes verrouillées.
- **Protégez le compte Google** par la validation en deux étapes.

## 1. Le serveur est en panne : « Restaurer comme serveur » (environ une heure)
1. **Laissez l'ancien serveur éteint.** Jamais deux serveurs en même temps.
2. Sur un autre ordinateur (Windows 11, 64 bits) : lancez `Alyassir-Setup.exe` en administrateur.
3. Choisissez « **Restaurer comme serveur** ».
4. Choisissez la sauvegarde la plus récente (le fichier finit par `.dump.enc`, ou `.dump` pour une ancienne) :
   - dans Google Drive : `hourly` pour les sauvegardes horaires, ou le dossier du mois pour les quotidiennes ;
   - ou sur la clé USB.
   - Laissez le fichier `.sha256` à côté.
   - Le programme demande **le code écrit sur la feuille** : tapez-le tel quel, les tirets ne sont pas nécessaires.
5. Notez l'**adresse** et l'**empreinte** affichées à la fin.
6. Le gérant se connecte avec son **ancien mot de passe**, les employés aussi.
7. **Sur chaque poste :** sur l'écran de connexion, cliquez sur « Paramètres de connexion au serveur », saisissez la nouvelle adresse, comparez l'empreinte caractère par caractère, puis enregistrez.
8. Dans l'écran « Sauvegardes » : vérifiez qu'une nouvelle sauvegarde a été faite et qu'elle est « Verrouillée » (même code), puis choisissez la clé USB qui reste sur le serveur.

## 2. Revenir à une sauvegarde précédente (le serveur marche)
- Grosse erreur dans les données ? Le gérant ouvre « Sauvegardes », choisit la sauvegarde, puis « Restaurer », et tape son mot de passe.
- Avant de restaurer, le programme fait une **copie de sécurité** de l'état actuel ; elle apparaît dans la liste comme « Copie de sécurité avant restauration ».
- Après la restauration, chacun se reconnecte.

## 3. Pendant la panne : reçus papier
- Utilisez le **carnet de reçus papier pré-numérotés**. Notez le numéro, la date, le client et le montant, et gardez la copie.
- Au retour du serveur, saisissez chaque opération avec le numéro dans le champ « **N° du reçu papier** ».

## 4. « Impossible de joindre le serveur » après un redémarrage
- Cause la plus fréquente : la box a donné un nouveau numéro à l'ordinateur serveur. Chaque poste cherche tout seul le serveur à ses autres adresses : attendez une demi-minute, puis réessayez.
- Si le message reste : sur l'écran de connexion, cliquez sur « Paramètres de connexion au serveur » et saisissez le **nom de l'ordinateur serveur** (par exemple `PC-SERVEUR:4100`) au lieu du numéro : le nom ne change pas. Sur le serveur lui-même, saisissez `127.0.0.1`. L'empreinte reste la même.
- En prévention : demandez au technicien réseau une « réservation d'adresse » (DHCP) pour le serveur dans la box.

## 5. Éteindre correctement le serveur
- Dans Windows : « Démarrer », puis « Marche/Arrêt », puis « Arrêter ». **Ne coupez jamais le courant** pendant que l'ordinateur tourne.
- Au démarrage, le serveur et la base reviennent tout seuls ; la sauvegarde quotidienne manquée est faite automatiquement.

## 6. Barre rouge : l'heure de l'ordinateur serveur
- L'enregistrement est arrêté pour ne pas écrire de fausses dates. La lecture fonctionne.
- **L'heure est fausse ?** Sur l'ordinateur serveur : « Paramètres Windows », puis « Heure et langue », puis « Date et heure ». Corrigez la date, l'heure et le fuseau horaire (Casablanca). Le travail reprend tout seul en une minute.
- **L'heure est juste ?** (par exemple après plus de 7 jours de congé) Le gérant clique sur « L'heure est juste » et tape son mot de passe.

## 7. Une mise à jour n'a pas réussi
- **« Le programme précédent est de retour » :** continuez à travailler, puis envoyez une photo de l'écran au support.
- **Coupure de courant pendant la mise à jour, ou le serveur ne répond pas :** redémarrez l'ordinateur, puis relancez **le même programme d'installation**. Ne supprimez aucun fichier.
