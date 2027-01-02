; Alyassir installer — Phase 0 spike.
; Built on GitHub (see .github/workflows/phase0-installer.yml):
;   iscc /DAppVersion=0.0.1 /DStageDir=<stage> alyassir.iss
;
; Silent use (automated tests):
;   Alyassir-Setup.exe /VERYSILENT /SUPPRESSMSGBOXES /MODE=server /PORT=4100 /DATADIR="C:\ProgramData\Alyassir"
;   Alyassir-Setup.exe /VERYSILENT /SUPPRESSMSGBOXES /MODE=user

#ifndef AppVersion
  #define AppVersion "0.0.0"
#endif
#ifndef StageDir
  #define StageDir "stage"
#endif

[Setup]
AppId={{6C7E2B0F-3B7A-4E5B-9C0D-8A1F4E2D9B31}
; 05/12/2026: the program is called «وكالتي» (Wakalati); folders, files and services keep the old name.
AppName={cm:AppTitle}
AppVersion={#AppVersion}
AppPublisher=Wakalati
DefaultDirName={autopf}\Alyassir
DisableDirPage=yes
DisableProgramGroupPage=yes
PrivilegesRequired=admin
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
; Target is Windows 11 (SPEC 1). 10.0.17763 is the floor so the GitHub test machines (Windows Server) can run it.
MinVersion=10.0.17763
OutputDir=output
OutputBaseFilename=Alyassir-Setup-{#AppVersion}
Compression=lzma2/ultra64
SolidCompression=yes
WizardStyle=modern
SetupLogging=yes
ShowLanguageDialog=yes
LanguageDetectionMethod=uilanguage
UninstallDisplayIcon={app}\desktop\Alyassir.exe
UninstallDisplayName={cm:AppTitle}
SetupIconFile=..\apps\desktop\src-tauri\icons\icon.ico

[Languages]
Name: "ar"; MessagesFile: "languages\Arabic.isl"
Name: "fr"; MessagesFile: "compiler:Languages\French.isl"

[CustomMessages]
ar.AppTitle=وكالتي
fr.AppTitle=Wakalati
ar.OlderVersion=على هذا الحاسوب الإصدار %1، وهو أحدث من إصدار هذا المثبّت (%2).%n%nلم يتغيّر شيء. استعمل أحدث مثبّت.
fr.OlderVersion=Ce poste a déjà la version %1, plus récente que celle de cet installateur (%2).%n%nRien n'a été modifié. Utilisez l'installateur le plus récent.
ar.UserBecomesServer=هذا حاسوب مستخدم: برنامجه يتصل بخادم الوكالة. إن جعلته خادمًا فستصبح له بيانات منفصلة وفارغة، بعيدة عن بيانات الوكالة.%n%nهل تريد حقًا أن تجعله خادمًا؟ لتحديث البرنامج فقط، اختر «لا» ثم «حاسوب مستخدم».
fr.UserBecomesServer=Ceci est un poste utilisateur : son programme se connecte au serveur de l'agence. Si vous en faites un serveur, il aura des données à part, vides, sans lien avec celles de l'agence.%n%nVoulez-vous vraiment en faire un serveur ? Pour une simple mise à jour, choisissez « Non » puis « Poste utilisateur ».
ar.ModeTitle=نوع هذا الحاسوب
ar.ModeDesc=هل هذا حاسوب خادم أم حاسوب مستخدم؟
ar.ModeSub=اختر «حاسوب خادم» لجهاز واحد فقط في الوكالة. هو الذي يحفظ البيانات ويجب أن يبقى مشغّلًا طوال الدوام.
ar.ModeServer=حاسوب خادم (يحفظ البيانات، ويمكن العمل عليه أيضًا)
ar.ModeUser=حاسوب مستخدم (يتصل بالخادم فقط)
ar.ModeRestore=استعادة كخادم: خادم جديد من نسخة احتياطية (بعد تعطل الخادم القديم)
ar.RestoreTitle=ملف النسخة الاحتياطية
ar.RestoreDesc=النسخة التي تعود منها بيانات الوكالة
ar.RestoreSub=اختر ملف النسخة (ينتهي اسمه بـ .enc أو .dump) من Google Drive أو من مفتاح USB. يدخل المدير بعد ذلك بكلمة مروره القديمة. أبقِ الخادم القديم مطفأً.
ar.RestoreFile=ملف النسخة:
ar.ErrRestoreFile=اختر ملف نسخة موجودًا.
ar.CodeTitle=رقم قفل النسخ الاحتياطية
ar.CodeDesc=هذه النسخة مقفلة
ar.CodeSub=اكتب الرقم المطبوع في الورقة التي يحتفظ بها المدير: 30 رقمًا في 6 مجموعات. الشرطات والمسافات غير ضرورية.
ar.CodeLabel=الرقم:
ar.ErrCode=هذا ليس رقم الورقة: فيه خطأ في الكتابة أو ينقصه رقم. راجع المجموعات الست واحدة واحدة.
ar.Restoring=جارٍ إعداد الخادم واستعادة بيانات الوكالة من النسخة… قد يستغرق ذلك بضع دقائق.
ar.RestoreDoneTitle=تمت استعادة الخادم
ar.RestoreDoneNote=على كل حاسوب مستخدم: افتح «الاتصال بالخادم» واكتب العنوان الجديد وقارن البصمة الجديدة.
ar.Err_E_RESTORE_FILE=ملف النسخة غير موجود.
ar.Err_E_RESTORE_CODE=الرقم لا يفتح هذه النسخة. استعمل الورقة المطبوعة من برنامج هذه الوكالة، واترك اسم الملف كما هو (ينتهي بـ .enc).
ar.Err_E_RESTORE_CORRUPT=ملف النسخة تالف أو غير كامل. اختر نسخة أخرى.
ar.Err_E_RESTORE_NEWER=هذه النسخة من إصدار أحدث من البرنامج. ثبّت الإصدار الأحدث ثم أعد المحاولة.
ar.Err_E_RESTORE=تعذّرت استعادة البيانات من النسخة.
ar.ServerTitle=إعدادات الخادم
ar.ServerDesc=المنفذ الذي تتصل عبره الأجهزة الأخرى
ar.ServerSub=اترك القيمة 4100 إلا إذا طُلب منك غيرها.
ar.PortLabel=المنفذ:
ar.PortInvalid=المنفذ يجب أن يكون رقمًا بين 1024 و65535، وغير 5433.
ar.PortBusy=المنفذ %1 مستعمل من برنامج آخر. هل تريد استعمال المنفذ %2 بدلًا منه؟
ar.PortNoneFree=المنفذ %1 مستعمل ولم يُعثر على منفذ بديل. اكتب منفذًا آخر.
ar.DataTitle=مجلد بيانات التطبيق
ar.DataDesc=أين تُحفظ قاعدة البيانات على هذا الحاسوب؟
ar.DataSub=اترك المجلد المقترح إلا إذا طُلب منك غيره.
ar.Configuring=جارٍ إعداد الخادم وقاعدة البيانات واختبارهما… قد يستغرق ذلك دقيقتين.
ar.DoneTitle=اكتمل إعداد الخادم
ar.DoneDesc=احتفظ بهذه المعلومات: ستحتاجها على كل حاسوب مستخدم.
ar.DoneSub=المعلومات محفوظة أيضًا في الملف:
ar.DoneLocal=على هذا الحاسوب (الخادم نفسه):
ar.DoneAddress=على الحواسيب الأخرى (الأول باسم الحاسوب وهو المستحسن لأنه لا يتغير، أما الأرقام فقد تتغير إذا غيّرها الراوتر):
ar.DoneFingerprint=بصمة الخادم (قارنها على كل حاسوب مستخدم):
ar.DoneRecovery=رمز استعادة حساب المدير (اطبعه الآن واحفظه مع أوراق الوكالة؛ لا يظهر مرة أخرى):
ar.ResetShortcut=وكالتي - إعادة تعيين كلمة مرور المدير
ar.FailTitle=تعذّر إعداد الخادم
ar.FailDesc=تم التراجع عن كل التغييرات ولم يتغير شيء في هذا الحاسوب.
ar.FailCode=رمز الخطأ للدعم: %1 (الخطوة: %2)
ar.FailLog=ملف السجل: %1
ar.Err_E_ALREADY_INSTALLED=خادم وكالتي مثبّت مسبقًا على هذا الحاسوب.
ar.Err_E_DATA_EXISTS=مجلد البيانات يحتوي مسبقًا على قاعدة بيانات. لم نلمسها حفاظًا على بياناتك. اختر مجلدًا آخر أو اتصل بالدعم.
ar.Err_E_API_PORT_IN_USE=المنفذ المختار أصبح مستعملًا من برنامج آخر. أعد التثبيت واختر منفذًا آخر.
ar.Err_E_PG_PORT_IN_USE=المنفذ 5433 الخاص بقاعدة البيانات مستعمل من برنامج آخر على هذا الحاسوب.
ar.Err_E_HEALTH=الخادم لم يُجب على الاختبار النهائي.
ar.Err_Generic=حدث خطأ أثناء الإعداد.
ar.AgencyTitle=الوكالة والمدير
ar.TestAgencyName=وكالة اليسير للتأمين
ar.AgencyDesc=اسم الوكالة وحساب المدير الأول
ar.AgencySub=المدير هو صاحب كل الصلاحيات. احفظ كلمة المرور في مكان آمن: لا توجد استعادة عبر البريد.
ar.AgencyName=اسم الوكالة:
ar.ManagerUser=اسم مستخدم المدير (حروف لاتينية وأرقام، دون مسافات):
ar.ManagerPass=كلمة مرور المدير (10 أحرف على الأقل):
ar.ManagerPass2=أعد كتابة كلمة المرور:
ar.ErrAgency=اكتب اسم الوكالة.
ar.ErrUser=اسم المستخدم: من 3 إلى 32 حرفًا لاتينيًا أو رقمًا أو . _ - دون مسافات.
ar.ErrPass=كلمة مرور المدير قصيرة: 10 أحرف على الأقل.
ar.ErrPass2=كلمتا المرور غير متطابقتين.
ar.BackupTitle=مجلد النسخ الاحتياطي
ar.BackupDesc=مجلد على هذا الحاسوب يرفعه تطبيق Google Drive
ar.BackupSub=تُحفظ فيه النسخ (كل ساعة واليومية). يُنشأ إن لم يكن موجودًا. بعد التثبيت أضفه مرة واحدة في تطبيق Google Drive («مجلدات من حاسوبي»).
ar.ErrBackupDir=المجلد غير موجود. اختر مجلدًا موجودًا.
ar.Updating=جارٍ تحديث الخادم: نسخة احتياطية، ثم تحديث قاعدة البيانات، ثم إعادة التشغيل…
ar.RollingBack=لم ينجح التحديث. جارٍ إرجاع البرنامج السابق والبيانات كما كانت…
ar.UpdateDoneTitle=اكتمل تحديث الخادم
ar.UpdateFailTitle=تعذّر تحديث الخادم
ar.UpdateFailDesc=عاد البرنامج السابق والبيانات كما كانت قبل التحديث. الخادم يعمل ويمكنكم متابعة العمل.
ar.UpdateFailDown=البيانات محفوظة، لكن الخادم لم يُجب بعد إرجاع البرنامج السابق. أعد تشغيل الحاسوب ثم شغّل هذا المثبّت من جديد. إن بقي المشكل فاتصل بالدعم.
ar.MoveFailed=تعذّر حفظ البرنامج الحالي جانبًا قبل التحديث، فلم يُغيَّر شيء. أغلق النوافذ المفتوحة وأعد تشغيل الحاسوب ثم أعد المحاولة.
ar.StopFailed=تعذّر إيقاف خدمات وكالتي لتحديثها. أعد تشغيل الحاسوب ثم أعد المحاولة.
ar.Err_E_BOOTSTRAP_USERNAME=اسم مستخدم المدير غير صحيح.
ar.Err_E_BOOTSTRAP_PASSWORD=كلمة مرور المدير قصيرة.
ar.Err_E_BOOTSTRAP_BACKUP_DIR=مجلد النسخ الاحتياطي غير موجود.
ar.Err_E_BACKUP=تعذّرت النسخة الاحتياطية قبل التحديث، فلم يُغيَّر شيء.
ar.Err_E_MIGRATION=تعذّر تحديث قاعدة البيانات. أعيدت كما كانت قبل التحديث.

fr.ModeTitle=Type de cet ordinateur
fr.ModeDesc=Cet ordinateur est-il le serveur ou un poste utilisateur ?
fr.ModeSub=Choisissez « Ordinateur serveur » pour un seul appareil de l'agence. Il conserve les données et doit rester allumé pendant les heures de travail.
fr.ModeServer=Ordinateur serveur (conserve les données, utilisable aussi comme poste)
fr.ModeUser=Poste utilisateur (se connecte uniquement au serveur)
fr.ModeRestore=Restaurer comme serveur : nouveau serveur à partir d'une sauvegarde (après une panne de l'ancien)
fr.RestoreTitle=Fichier de sauvegarde
fr.RestoreDesc=La sauvegarde d'où reviennent les données de l'agence
fr.RestoreSub=Choisissez le fichier (son nom finit par .enc ou .dump) dans Google Drive ou sur la clé USB. Le gérant se connecte ensuite avec son ancien mot de passe. Laissez l'ancien serveur éteint.
fr.RestoreFile=Fichier de sauvegarde :
fr.ErrRestoreFile=Choisissez un fichier de sauvegarde existant.
fr.CodeTitle=Code des sauvegardes
fr.CodeDesc=Cette sauvegarde est verrouillée
fr.CodeSub=Saisissez le code imprimé sur la feuille gardée par le gérant : 30 chiffres en 6 groupes. Les tirets et les espaces ne sont pas nécessaires.
fr.CodeLabel=Code :
fr.ErrCode=Ce n'est pas le code de la feuille : il y a une faute de frappe ou il manque un chiffre. Vérifiez les six groupes un par un.
fr.Restoring=Configuration du serveur et restauration des données de l'agence… Cela peut prendre quelques minutes.
fr.RestoreDoneTitle=Serveur restauré
fr.RestoreDoneNote=Sur chaque poste utilisateur : ouvrez « Connexion au serveur », saisissez la nouvelle adresse et comparez la nouvelle empreinte.
fr.Err_E_RESTORE_FILE=Le fichier de sauvegarde est introuvable.
fr.Err_E_RESTORE_CODE=Ce code n'ouvre pas cette sauvegarde. Utilisez la feuille imprimée par le programme de cette agence et gardez le nom du fichier (il finit par .enc).
fr.Err_E_RESTORE_CORRUPT=Le fichier de sauvegarde est abîmé ou incomplet. Choisissez-en un autre.
fr.Err_E_RESTORE_NEWER=Cette sauvegarde vient d'une version plus récente. Installez cette version puis réessayez.
fr.Err_E_RESTORE=La restauration des données a échoué.
fr.ServerTitle=Paramètres du serveur
fr.ServerDesc=Port par lequel les autres postes se connectent
fr.ServerSub=Laissez 4100 sauf indication contraire.
fr.PortLabel=Port :
fr.PortInvalid=Le port doit être un nombre entre 1024 et 65535, différent de 5433.
fr.PortBusy=Le port %1 est utilisé par un autre programme. Utiliser le port %2 à la place ?
fr.PortNoneFree=Le port %1 est utilisé et aucun port de remplacement n'a été trouvé. Saisissez un autre port.
fr.DataTitle=Dossier des données de l'application
fr.DataDesc=Où enregistrer la base de données sur cet ordinateur ?
fr.DataSub=Laissez le dossier proposé sauf indication contraire.
fr.Configuring=Configuration et test du serveur et de la base de données… Cela peut prendre deux minutes.
fr.DoneTitle=Serveur configuré
fr.DoneDesc=Conservez ces informations : elles seront demandées sur chaque poste utilisateur.
fr.DoneSub=Ces informations sont aussi enregistrées dans le fichier :
fr.DoneLocal=Sur cet ordinateur (le serveur lui-même) :
fr.DoneAddress=Sur les autres postes (la première, au nom de l'ordinateur, est conseillée car elle ne change pas ; les numéros peuvent changer si la box les modifie) :
fr.DoneFingerprint=Empreinte du serveur (à comparer sur chaque poste) :
fr.DoneRecovery=Code de récupération du compte gérant (imprimez-le maintenant et gardez-le avec les papiers de l'agence ; il ne sera plus affiché) :
fr.ResetShortcut=Wakalati - réinitialiser le mot de passe du gérant
fr.FailTitle=La configuration du serveur a échoué
fr.FailDesc=Toutes les modifications ont été annulées ; rien n'a changé sur cet ordinateur.
fr.FailCode=Code d'erreur pour le support : %1 (étape : %2)
fr.FailLog=Fichier journal : %1
fr.Err_E_ALREADY_INSTALLED=Le serveur Wakalati est déjà installé sur cet ordinateur.
fr.Err_E_DATA_EXISTS=Le dossier de données contient déjà une base de données. Elle n'a pas été modifiée pour protéger vos données. Choisissez un autre dossier ou contactez le support.
fr.Err_E_API_PORT_IN_USE=Le port choisi est maintenant utilisé par un autre programme. Relancez l'installation et choisissez un autre port.
fr.Err_E_PG_PORT_IN_USE=Le port 5433 de la base de données est utilisé par un autre programme sur cet ordinateur.
fr.Err_E_HEALTH=Le serveur n'a pas répondu au test final.
fr.Err_Generic=Une erreur est survenue pendant la configuration.
fr.AgencyTitle=Agence et gérant
fr.TestAgencyName=وكالة اليسير للتأمين
fr.AgencyDesc=Nom de l'agence et compte du premier gérant
fr.AgencySub=Le gérant a tous les droits. Conservez son mot de passe en lieu sûr : il n'y a pas de récupération par e-mail.
fr.AgencyName=Nom de l'agence :
fr.ManagerUser=Nom d'utilisateur du gérant (lettres latines et chiffres, sans espace) :
fr.ManagerPass=Mot de passe du gérant (10 caractères au minimum) :
fr.ManagerPass2=Répétez le mot de passe :
fr.ErrAgency=Saisissez le nom de l'agence.
fr.ErrUser=Nom d'utilisateur : de 3 à 32 lettres latines, chiffres ou . _ - sans espace.
fr.ErrPass=Mot de passe du gérant trop court : 10 caractères au minimum.
fr.ErrPass2=Les deux mots de passe ne correspondent pas.
fr.BackupTitle=Dossier de sauvegarde
fr.BackupDesc=Dossier de cet ordinateur envoyé par l'application Google Drive
fr.BackupSub=Les sauvegardes (horaires et quotidiennes) y sont enregistrées. Il est créé s'il n'existe pas. Après l'installation, ajoutez-le une fois dans l'application Google Drive (« Dossiers de mon ordinateur »).
fr.ErrBackupDir=Ce dossier n'existe pas. Choisissez un dossier existant.
fr.Updating=Mise à jour du serveur : sauvegarde, puis mise à jour de la base de données, puis redémarrage…
fr.UpdateDoneTitle=Serveur mis à jour
fr.UpdateFailTitle=La mise à jour du serveur a échoué
fr.RollingBack=La mise à jour n'a pas réussi. Retour au programme précédent et aux données d'avant…
fr.UpdateFailDesc=Le programme précédent et les données d'avant la mise à jour sont de retour. Le serveur fonctionne, vous pouvez continuer à travailler.
fr.UpdateFailDown=Les données sont conservées, mais le serveur n'a pas répondu après le retour au programme précédent. Redémarrez l'ordinateur puis relancez ce programme d'installation. Si le problème continue, contactez le support.
fr.MoveFailed=Impossible de mettre de côté le programme actuel avant la mise à jour ; rien n'a été modifié. Fermez les fenêtres ouvertes, redémarrez l'ordinateur puis réessayez.
fr.StopFailed=Impossible d'arrêter les services Wakalati pour la mise à jour. Redémarrez l'ordinateur puis réessayez.
fr.Err_E_BOOTSTRAP_USERNAME=Nom d'utilisateur du gérant incorrect.
fr.Err_E_BOOTSTRAP_PASSWORD=Mot de passe du gérant trop court.
fr.Err_E_BOOTSTRAP_BACKUP_DIR=Le dossier de sauvegarde n'existe pas.
fr.Err_E_BACKUP=La sauvegarde avant mise à jour a échoué ; rien n'a été modifié.
fr.Err_E_MIGRATION=La mise à jour de la base de données a échoué. Elle a été remise dans son état d'avant.

[Tasks]
Name: "desktopicon"; Description: "{cm:CreateDesktopIcon}"; GroupDescription: "{cm:AdditionalIcons}"

[Files]
; Desktop app: on every computer.
Source: "{#StageDir}\desktop\*"; DestDir: "{app}\desktop"; Flags: ignoreversion recursesubdirs createallsubdirs
; Server parts: only on the server computer.
Source: "{#StageDir}\server\*"; DestDir: "{app}\server"; Flags: ignoreversion recursesubdirs createallsubdirs; Check: IsServerMode
Source: "{#StageDir}\pgsql\*"; DestDir: "{app}\pgsql"; Flags: ignoreversion recursesubdirs createallsubdirs; Check: IsServerMode
Source: "{#StageDir}\service\WinSW-x64.exe"; DestDir: "{app}\service"; Flags: ignoreversion; Check: IsServerMode

[InstallDelete]
; 05/12/2026: the shortcuts of the old name go when updating (the new ones carry «وكالتي»).
Type: files; Name: "{autoprograms}\Alyassir.lnk"
Type: files; Name: "{autodesktop}\Alyassir.lnk"
Type: files; Name: "{autoprograms}\اليسير - إعادة تعيين كلمة مرور المدير.lnk"
Type: files; Name: "{autoprograms}\Alyassir - réinitialiser le mot de passe du gérant.lnk"

[Icons]
Name: "{autoprograms}\{cm:AppTitle}"; Filename: "{app}\desktop\Alyassir.exe"
Name: "{autodesktop}\{cm:AppTitle}"; Filename: "{app}\desktop\Alyassir.exe"; Tasks: desktopicon
; Phase 8A: new password for the manager, on the server computer only (asks for administrator rights).
Name: "{autoprograms}\{cm:ResetShortcut}"; Filename: "{sys}\WindowsPowerShell\v1.0\powershell.exe"; Parameters: "-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File ""{app}\server\tools\reset-manager.ps1"""; IconFilename: "{app}\desktop\Alyassir.exe"; Check: IsServerMode

[Run]
Filename: "{app}\desktop\Alyassir.exe"; Description: "{cm:LaunchProgram,{cm:AppTitle}}"; Flags: nowait postinstall skipifsilent; Check: not ProvisionFailedCheck

[UninstallRun]
; Removes the Windows services and the firewall rule. The data folder is always kept.
Filename: "{app}\server\node.exe"; Parameters: """{app}\server\dist\setup\cli.js"" unprovision --app-dir ""{app}"""; Flags: runhidden waituntilterminated; RunOnceId: "Unprovision"; Check: IsServerMode

[Code]
var
  ModePage: TInputOptionWizardPage;
  PortPage: TInputQueryWizardPage;
  DataPage: TInputDirWizardPage;
  AgencyPage: TInputQueryWizardPage;
  BackupPage: TInputDirWizardPage;
  RestorePage: TInputFileWizardPage;
  RestoreCodePage: TInputQueryWizardPage;
  ResultPage: TOutputMsgMemoWizardPage;
  ProvisionRan: Boolean;
  ProvisionFailed: Boolean;
  IsUpgrade: Boolean;
  { The program is here without a server: a computer of an employee. }
  IsUserComputer: Boolean;
  UpgradeNeedsBootstrap: Boolean;
  UpgradeDataDir: String;
  ResultText: String;
  { Agency page values, copied when Next is clicked: later reads of the page can lose Arabic letters. }
  AgencyName, ManagerName, ManagerPassword, BackupFolder: String;
  { Update with a way back: the program folder, and whether the old program is aside right now. }
  UpdateDir: String;
  OldProgramAside: Boolean;
  RollbackFailed: Boolean;

function StateFile: String;
begin
  Result := ExpandConstant('{autopf}\Alyassir\provision-state.json');
end;

{ Reads a string value from the small JSON state file written by setup. }
function JsonString(Json, Key: String): String;
var
  P: Integer;
  Rest: String;
begin
  Result := '';
  P := Pos('"' + Key + '": "', Json);
  if P = 0 then Exit;
  Rest := Copy(Json, P + Length(Key) + 5, Length(Json));
  P := Pos('"', Rest);
  if P = 0 then Exit;
  Result := Copy(Rest, 1, P - 1);
  StringChangeEx(Result, '\\', '\', True);
end;

{ The version installed on this computer, or ''. On a server, the one of its state file: it changes only when
  an update has succeeded. }
function InstalledVersion: String;
var
  State: AnsiString;
begin
  Result := '';
  if LoadStringFromFile(StateFile, State) then
    Result := JsonString(String(State), 'version')
  else if not RegQueryStringValue(HKLM, 'Software\Microsoft\Windows\CurrentVersion\Uninstall\{6C7E2B0F-3B7A-4E5B-9C0D-8A1F4E2D9B31}_is1',
    'DisplayVersion', Result) then
    Result := '';
end;

{ Never an older program over a newer one (owner decision 01/01/2027): the older one does not know the data of
  the newer. The same version again is allowed (a repair). Setup ends with exit code 1. }
function InitializeSetup: Boolean;
var
  Here, This: Int64;
  Installed: String;
begin
  Result := True;
  Installed := InstalledVersion;
  if Installed = '' then Exit;
  if StrToVersion(Installed, Here) and StrToVersion('{#AppVersion}', This) and (ComparePackedVersion(This, Here) < 0) then
  begin
    Log('Refused: version ' + Installed + ' is installed, this one is {#AppVersion}');
    SuppressibleMsgBox(FmtMessage(CustomMessage('OlderVersion'), [Installed, '{#AppVersion}']), mbError, MB_OK, IDOK);
    Result := False;
  end;
end;

function IsServerMode: Boolean;
begin
  Result := IsUpgrade or ModePage.Values[0] or ModePage.Values[2];
end;

{ "Restore as server" (SPEC 20.1): a new server whose data comes from a backup file. }
function IsRestoreMode: Boolean;
begin
  Result := (not IsUpgrade) and ModePage.Values[2];
end;

{ The chosen backup is locked with the 30-digit code (owner decision 29/12/2026). }
function RestoreIsLocked: Boolean;
begin
  Result := IsRestoreMode and (Lowercase(ExtractFileExt(RestorePage.Values[0])) = '.enc');
end;

{ The 30 digits of the paper from what was typed (Arabic digits too), or '' when it cannot be the code:
  the same check as the server (packages/domain/src/backup-code.ts). }
function CleanBackupCode(S: String): String;
var
  I, C, R: Integer;
begin
  Result := '';
  R := 0;
  for I := 1 to Length(S) do
  begin
    C := Ord(S[I]);
    if (C >= $0660) and (C <= $0669) then
      C := C - $0660 + 48;
    if (C >= $06F0) and (C <= $06F9) then
      C := C - $06F0 + 48;
    if (C >= 48) and (C <= 57) then
    begin
      Result := Result + Chr(C);
      R := (R * 10 + C - 48) mod 97;
    end;
  end;
  if (Length(Result) <> 30) or (R <> 1) then
    Result := '';
end;

function NeedsBootstrap: Boolean;
begin
  Result := IsServerMode and ((not IsUpgrade) or UpgradeNeedsBootstrap);
end;

function ProvisionFailedCheck: Boolean;
begin
  Result := ProvisionFailed;
end;

function DataDir: String;
begin
  if IsUpgrade then
    Result := UpgradeDataDir
  else
    Result := DataPage.Values[0];
end;

function ResultIni: String;
begin
  Result := AddBackslash(DataDir) + 'setup-result.json.ini';
end;

{ Asks Windows whether something listens on the port (works on any Windows language). }
function PortInUse(Port: Integer): Boolean;
var
  Code: Integer;
begin
  Exec('powershell.exe',
    '-NoProfile -NonInteractive -Command "if (Get-NetTCPConnection -State Listen -LocalPort ' + IntToStr(Port) +
    ' -ErrorAction SilentlyContinue) { exit 3 } else { exit 0 }"', '', SW_HIDE, ewWaitUntilTerminated, Code);
  Result := (Code = 3);
end;

function SuggestPort(From: Integer): Integer;
var
  P: Integer;
begin
  Result := 0;
  for P := From + 1 to From + 50 do
    if (P <> 5433) and (not PortInUse(P)) then
    begin
      Result := P;
      Exit;
    end;
end;

function ValidUsername(U: String): Boolean;
var
  I: Integer;
  C: Char;
begin
  Result := (Length(U) >= 3) and (Length(U) <= 32);
  if not Result then Exit;
  for I := 1 to Length(U) do
  begin
    C := U[I];
    if not (((C >= 'a') and (C <= 'z')) or ((C >= 'A') and (C <= 'Z')) or ((C >= '0') and (C <= '9')) or
      (C = '.') or (C = '_') or (C = '-')) then
    begin
      Result := False;
      Exit;
    end;
  end;
end;

procedure InitializeWizard;
var
  Mode, Dir: String;
  State: AnsiString;
begin
  IsUpgrade := FileExists(StateFile);
  if IsUpgrade then
  begin
    LoadStringFromFile(StateFile, State);
    UpgradeDataDir := JsonString(String(State), 'dataDir');
    UpgradeNeedsBootstrap := Pos('"bootstrapped": true', String(State)) = 0;
    Log('Update of an existing server. Data folder: ' + UpgradeDataDir);
  end;

  ModePage := CreateInputOptionPage(wpWelcome, CustomMessage('ModeTitle'), CustomMessage('ModeDesc'),
    CustomMessage('ModeSub'), True, False);
  ModePage.Add(CustomMessage('ModeServer'));
  ModePage.Add(CustomMessage('ModeUser'));
  ModePage.Add(CustomMessage('ModeRestore'));
  IsUserComputer := (not IsUpgrade) and FileExists(ExpandConstant('{autopf}\Alyassir\desktop\Alyassir.exe'));
  Mode := Lowercase(ExpandConstant('{param:MODE|}'));
  { An update of an employee's computer stays what it is, unless somebody says otherwise. }
  if (Mode = '') and IsUserComputer then
    Mode := 'user';
  ModePage.Values[0] := (Mode <> 'user') and (Mode <> 'restore');
  ModePage.Values[1] := (Mode = 'user');
  ModePage.Values[2] := (Mode = 'restore');

  PortPage := CreateInputQueryPage(ModePage.ID, CustomMessage('ServerTitle'), CustomMessage('ServerDesc'),
    CustomMessage('ServerSub'));
  PortPage.Add(CustomMessage('PortLabel'), False);
  PortPage.Values[0] := ExpandConstant('{param:PORT|4100}');

  DataPage := CreateInputDirPage(PortPage.ID, CustomMessage('DataTitle'), CustomMessage('DataDesc'),
    CustomMessage('DataSub'), False, '');
  DataPage.Add('');
  Dir := ExpandConstant('{param:DATADIR|}');
  if Dir = '' then
    Dir := ExpandConstant('{commonappdata}\Alyassir');
  DataPage.Values[0] := Dir;

  AgencyPage := CreateInputQueryPage(DataPage.ID, CustomMessage('AgencyTitle'), CustomMessage('AgencyDesc'),
    CustomMessage('AgencySub'));
  AgencyPage.Add(CustomMessage('AgencyName'), False);
  AgencyPage.Add(CustomMessage('ManagerUser'), False);
  AgencyPage.Add(CustomMessage('ManagerPass'), True);
  AgencyPage.Add(CustomMessage('ManagerPass2'), True);
  AgencyPage.Values[0] := ExpandConstant('{param:AGENCY|}');
  { Automated tests: command-line options lose Arabic letters, so an Arabic name comes from the
    messages file instead. A person types the name in the page, which keeps it intact. }
  if ExpandConstant('{param:TESTAGENCY|}') = '1' then
  begin
    AgencyPage.Values[0] := CustomMessage('TestAgencyName');
  end;
  AgencyPage.Values[1] := ExpandConstant('{param:MANAGER|}');
  AgencyPage.Values[2] := ExpandConstant('{param:MANAGERPASS|}');
  AgencyPage.Values[3] := ExpandConstant('{param:MANAGERPASS|}');

  BackupPage := CreateInputDirPage(AgencyPage.ID, CustomMessage('BackupTitle'), CustomMessage('BackupDesc'),
    CustomMessage('BackupSub'), False, '');
  BackupPage.Add('');
  BackupPage.Values[0] := ExpandConstant('{param:BACKUPDIR|}');
  if BackupPage.Values[0] = '' then
    BackupPage.Values[0] := ExpandConstant('{sd}\Alyassir-Sauvegardes');

  RestorePage := CreateInputFilePage(DataPage.ID, CustomMessage('RestoreTitle'), CustomMessage('RestoreDesc'),
    CustomMessage('RestoreSub'));
  RestorePage.Add(CustomMessage('RestoreFile'), CustomMessage('AppTitle') + ' (*.enc;*.dump)|*.enc;*.dump', '');
  RestorePage.Values[0] := ExpandConstant('{param:BACKUPFILE|}');

  RestoreCodePage := CreateInputQueryPage(RestorePage.ID, CustomMessage('CodeTitle'), CustomMessage('CodeDesc'),
    CustomMessage('CodeSub'));
  RestoreCodePage.Add(CustomMessage('CodeLabel'), False);
  RestoreCodePage.Values[0] := ExpandConstant('{param:BACKUPCODE|}');

  ResultPage := CreateOutputMsgMemoPage(wpInstalling, CustomMessage('DoneTitle'), CustomMessage('DoneDesc'),
    CustomMessage('DoneSub'), '');
end;

function ShouldSkipPage(PageID: Integer): Boolean;
begin
  Result := False;
  if PageID = ModePage.ID then
    Result := IsUpgrade;
  if (PageID = PortPage.ID) or (PageID = DataPage.ID) then
    Result := IsUpgrade or (not IsServerMode);
  if PageID = AgencyPage.ID then
    Result := (not NeedsBootstrap) or IsRestoreMode;
  if PageID = BackupPage.ID then
    Result := not NeedsBootstrap;
  if PageID = RestorePage.ID then
    Result := not IsRestoreMode;
  if PageID = RestoreCodePage.ID then
    Result := not RestoreIsLocked;
  if PageID = ResultPage.ID then
    Result := not ProvisionRan;
end;

function CheckAgencyPage: Boolean;
begin
  Result := False;
  if Trim(AgencyPage.Values[0]) = '' then
    SuppressibleMsgBox(CustomMessage('ErrAgency'), mbError, MB_OK, IDOK)
  else if not ValidUsername(Trim(AgencyPage.Values[1])) then
    SuppressibleMsgBox(CustomMessage('ErrUser'), mbError, MB_OK, IDOK)
  else if Length(AgencyPage.Values[2]) < 10 then
    SuppressibleMsgBox(CustomMessage('ErrPass'), mbError, MB_OK, IDOK)
  else if AgencyPage.Values[2] <> AgencyPage.Values[3] then
    SuppressibleMsgBox(CustomMessage('ErrPass2'), mbError, MB_OK, IDOK)
  else
    Result := True;
end;

function NextButtonClick(CurPageID: Integer): Boolean;
var
  Port, Alt: Integer;
begin
  Result := True;
  if (CurPageID = ModePage.ID) and IsUserComputer and (not ModePage.Values[1]) and (not WizardSilent) then
  begin
    Result := MsgBox(CustomMessage('UserBecomesServer'), mbConfirmation, MB_YESNO or MB_DEFBUTTON2) = IDYES;
    if not Result then Exit;
  end;
  if CurPageID = PortPage.ID then
  begin
    Port := StrToIntDef(Trim(PortPage.Values[0]), 0);
    if (Port < 1024) or (Port > 65535) or (Port = 5433) then
    begin
      SuppressibleMsgBox(CustomMessage('PortInvalid'), mbError, MB_OK, IDOK);
      Result := False;
      Exit;
    end;
    { In silent installs the chosen port is kept as is; setup then reports E_API_PORT_IN_USE. }
    if (not WizardSilent) and PortInUse(Port) then
    begin
      Alt := SuggestPort(Port);
      if Alt = 0 then
      begin
        SuppressibleMsgBox(FmtMessage(CustomMessage('PortNoneFree'), [IntToStr(Port)]), mbError, MB_OK, IDOK);
        Result := False;
      end
      else if SuppressibleMsgBox(FmtMessage(CustomMessage('PortBusy'), [IntToStr(Port), IntToStr(Alt)]),
        mbConfirmation, MB_YESNO, IDYES) = IDYES then
        PortPage.Values[0] := IntToStr(Alt)
      else
        Result := False;
    end;
  end;
  if CurPageID = AgencyPage.ID then
  begin
    Result := CheckAgencyPage;
    AgencyName := Trim(AgencyPage.Values[0]);
    ManagerName := Trim(AgencyPage.Values[1]);
    ManagerPassword := AgencyPage.Values[2];
  end;
  if CurPageID = RestorePage.ID then
  begin
    if not FileExists(RestorePage.Values[0]) then
    begin
      SuppressibleMsgBox(CustomMessage('ErrRestoreFile'), mbError, MB_OK, IDOK);
      Result := False;
    end;
  end;
  if CurPageID = RestoreCodePage.ID then
  begin
    if CleanBackupCode(RestoreCodePage.Values[0]) = '' then
    begin
      SuppressibleMsgBox(CustomMessage('ErrCode'), mbError, MB_OK, IDOK);
      Result := False;
    end;
  end;
  if CurPageID = BackupPage.ID then
  begin
    BackupFolder := BackupPage.Values[0];
    { The folder is created when missing (Google Drive uploads it once added in its app). }
    if not DirExists(BackupFolder) then
      ForceDirectories(BackupFolder);
    if not DirExists(BackupFolder) then
    begin
      SuppressibleMsgBox(CustomMessage('ErrBackupDir'), mbError, MB_OK, IDOK);
      Result := False;
    end;
  end;
end;

{ ---- Update with a way back (owner decision 28/12/2026) ----
  Before the new files are copied, the folders of the server program are renamed to "*.prev" (a rename
  is immediate and complete, even in a power cut) and the desktop program is copied to "desktop.prev".
  - The update succeeds: the "*.prev" folders are deleted.
  - It fails, or setup is closed in the middle: the helper puts the database back, the "*.prev" folders
    take their names again, and the old server is started and tested.
  - The computer stops in the middle: "update-pending.json" is still there next time, so this setup
    knows that "*.prev" is the good program, and starts the update again from it.
  See apps/server/src/setup/update-marker.ts for the two small files. }

function MarkerFile: String;
begin
  Result := UpdateDir + '\update-pending.json';
end;

{ The new server answered. It writes this in its backup folder; before 1.0.0, next to the marker. }
function UpdateStarted: Boolean;
begin
  Result := FileExists(UpgradeDataDir + '\backups\update-started.txt') or FileExists(UpdateDir + '\update-started.txt');
end;

procedure ForgetStarted;
begin
  DeleteFile(UpgradeDataDir + '\backups\update-started.txt');
  DeleteFile(UpdateDir + '\update-started.txt');
end;

function ServerPart(I: Integer): String;
begin
  case I of
    0: Result := UpdateDir + '\server';
    1: Result := UpdateDir + '\pgsql';
  else
    Result := UpdateDir + '\service';
  end;
end;

function DesktopExe: String;
begin
  Result := UpdateDir + '\desktop\Alyassir.exe';
end;

function OldDesktopExe: String;
begin
  Result := UpdateDir + '\desktop.prev\Alyassir.exe';
end;

{ An antivirus can hold a file for a few seconds after the services stop: try again for 20 seconds. }
function MoveFolder(FromDir, ToDir: String): Boolean;
var
  I: Integer;
begin
  Result := False;
  for I := 1 to 40 do
  begin
    if RenameFile(FromDir, ToDir) then
    begin
      Log('Moved ' + FromDir + ' to ' + ToDir);
      Result := True;
      Exit;
    end;
    Sleep(500);
  end;
  Log('Could NOT move ' + FromDir + ' to ' + ToDir);
end;

function RemoveFolder(Dir: String): Boolean;
var
  I: Integer;
begin
  for I := 1 to 20 do
  begin
    if not DirExists(Dir) then Break;
    if not DelTree(Dir, True, True, True) then Sleep(500);
  end;
  Result := not DirExists(Dir);
  if not Result then Log('Could NOT remove ' + Dir);
end;

{ False when the server program is still running afterwards. }
function StopServices: Boolean;
var
  Code: Integer;
begin
  Exec('powershell.exe', '-NoProfile -NonInteractive -Command "Stop-Service -Name AlyassirServer -Force -ErrorAction SilentlyContinue; ' +
    'Stop-Service -Name AlyassirPostgres -Force -ErrorAction SilentlyContinue; Start-Sleep -Seconds 2; ' +
    'if ((Get-Service AlyassirServer -ErrorAction SilentlyContinue).Status -eq ''Running'') { exit 4 }"',
    '', SW_HIDE, ewWaitUntilTerminated, Code);
  Result := Code <> 4;
end;

procedure StartServices;
var
  Code: Integer;
begin
  Exec('powershell.exe', '-NoProfile -NonInteractive -Command "Start-Service -Name AlyassirPostgres -ErrorAction SilentlyContinue; ' +
    'Start-Service -Name AlyassirServer -ErrorAction SilentlyContinue"', '', SW_HIDE, ewWaitUntilTerminated, Code);
end;

{ Without the helper (setup closed before it was copied): the services run and the port answers. }
function ServerAnswers: Boolean;
var
  Code: Integer;
begin
  if not Exec('powershell.exe', '-NoProfile -NonInteractive -Command "$port = (Get-Content -Raw -LiteralPath ''' + StateFile + ''' | ConvertFrom-Json).port; ' +
    'for ($i = 0; $i -lt 60; $i++) { try { $c = New-Object System.Net.Sockets.TcpClient; $c.Connect(''127.0.0.1'', $port); $c.Close(); exit 0 } catch { Start-Sleep -Seconds 2 } }; exit 1"',
    '', SW_HIDE, ewWaitUntilTerminated, Code) then
    Code := -1;
  Result := Code = 0;
end;

{ Runs one command of the setup helper that lies in this folder. True when it succeeded. }
function RunHelper(Folder, Command: String): Boolean;
var
  Code: Integer;
begin
  Result := False;
  if not (FileExists(Folder + '\node.exe') and FileExists(Folder + '\dist\setup\cli.js')) then Exit;
  if not Exec(Folder + '\node.exe', '"' + Folder + '\dist\setup\cli.js" ' + Command + ' --app-dir "' + UpdateDir + '"',
    ExpandConstant('{sys}'), SW_HIDE, ewWaitUntilTerminated, Code) then
    Code := -1;
  Log('Setup helper ' + Command + ': exit code ' + IntToStr(Code));
  Result := Code = 0;
end;

{ The old program aside. False when a folder is held by something; if OldProgramAside is already True then,
  a part of it was moved and the caller puts everything back. }
function PutOldProgramAside: Boolean;
var
  I: Integer;
  Cut: Boolean;
begin
  Result := False;
  { An earlier update was cut before the new program ever worked: "*.prev" is the good program. }
  Cut := FileExists(MarkerFile) and (not UpdateStarted);
  if Cut then
    Log('An earlier update was cut: starting again from the program it had put aside')
  else
  begin
    DeleteFile(MarkerFile);
    ForgetStarted;
  end;
  for I := 0 to 2 do
  begin
    RemoveFolder(ServerPart(I) + '.failed');
    if DirExists(ServerPart(I) + '.prev') then
    begin
      if Cut then
      begin
        { What the cut update had begun to copy. }
        if not RemoveFolder(ServerPart(I)) then Exit;
      end
      else
      begin
        { Left by a finished update: renamed first, so that a folder half deleted is never taken for a program. }
        if not MoveFolder(ServerPart(I) + '.prev', ServerPart(I) + '.failed') then Exit;
        RemoveFolder(ServerPart(I) + '.failed');
      end;
    end;
  end;
  if not Cut then
    RemoveFolder(UpdateDir + '\desktop.prev');
  if (not FileExists(MarkerFile)) and (not SaveStringToFile(MarkerFile, '{}', False)) then Exit;
  OldProgramAside := True;
  for I := 0 to 2 do
    if DirExists(ServerPart(I)) and (not DirExists(ServerPart(I) + '.prev')) then
      if not MoveFolder(ServerPart(I), ServerPart(I) + '.prev') then Exit;
  { The desktop program may be open: copied, not moved. Complete or absent (copied under another name first). }
  if FileExists(DesktopExe) and (not FileExists(OldDesktopExe)) then
  begin
    ForceDirectories(UpdateDir + '\desktop.prev');
    if not CopyFile(DesktopExe, UpdateDir + '\desktop.prev\copy.tmp', False) then Exit;
    if not RenameFile(UpdateDir + '\desktop.prev\copy.tmp', OldDesktopExe) then Exit;
  end;
  Result := True;
end;

function SameFile(A, B: String): Boolean;
begin
  Result := False;
  try
    Result := FileExists(A) and FileExists(B) and (GetSHA256OfFile(A) = GetSHA256OfFile(B));
  except
    Log('Could not compare ' + A + ' and ' + B + ': ' + GetExceptionMessage);
  end;
end;

{ Everything back as before the update. True when the old server runs and answers. }
function RollBackUpdate: Boolean;
var
  I: Integer;
  Marker: AnsiString;
  DataOk, FilesOk, Answers: Boolean;
begin
  OldProgramAside := False;
  Log('Going back to the program from before the update');
  { 1. The database and the service file, with the new program (it knows the backup). }
  Marker := '';
  LoadStringFromFile(MarkerFile, Marker);
  DataOk := Pos('"changing"', String(Marker)) = 0;
  if not DataOk then
    DataOk := RunHelper(ServerPart(0), 'rollback-update');
  if not DataOk then
  begin
    { The old program cannot open this database: everything stays, and running this setup again goes on from here. }
    Log('The database is not back as before: the old program is kept aside');
    StartServices;
    Result := False;
    Exit;
  end;
  { 2. The program files. }
  StopServices;
  FilesOk := True;
  for I := 0 to 2 do
    if DirExists(ServerPart(I) + '.prev') then
    begin
      RemoveFolder(ServerPart(I) + '.failed');
      if DirExists(ServerPart(I)) then
        MoveFolder(ServerPart(I), ServerPart(I) + '.failed');
      if not MoveFolder(ServerPart(I) + '.prev', ServerPart(I)) then
        FilesOk := False;
    end;
  if FileExists(OldDesktopExe) then
  begin
    { Often never replaced: something held it, which is why setup stopped. }
    if SameFile(OldDesktopExe, DesktopExe) or CopyFile(OldDesktopExe, DesktopExe, False) then
      RemoveFolder(UpdateDir + '\desktop.prev')
    else
      Log('The old desktop program could not be copied back');
  end;
  { 3. The old server, tested by the new helper (the old one may not know how). }
  Answers := RunHelper(ServerPart(0) + '.failed', 'start-previous');
  if not Answers then
  begin
    StartServices;
    Answers := ServerAnswers;
  end;
  if FilesOk then
  begin
    DeleteFile(MarkerFile);
    ForgetStarted;
  end;
  for I := 0 to 2 do
    RemoveFolder(ServerPart(I) + '.failed');
  Result := FilesOk and Answers;
  if Result then
    Log('Back to the program from before the update: the server answers')
  else
    Log('Back to the program from before the update: NOT confirmed');
end;

{ The update is finished: what was kept to go back is not needed any more. }
procedure ForgetOldProgram;
var
  I: Integer;
begin
  OldProgramAside := False;
  for I := 0 to 2 do
    RemoveFolder(ServerPart(I) + '.prev');
  RemoveFolder(UpdateDir + '\desktop.prev');
end;

{ Update: the services must stop so their program files can be moved and replaced. }
function PrepareToInstall(var NeedsRestart: Boolean): String;
begin
  Result := '';
  if (not IsUpgrade) or OldProgramAside then Exit;
  UpdateDir := RemoveBackslashUnlessRoot(ExpandConstant('{app}'));
  if not StopServices then
  begin
    StartServices;
    Result := CustomMessage('StopFailed');
    Exit;
  end;
  if not PutOldProgramAside then
  begin
    if OldProgramAside then
      RollBackUpdate
    else
      StartServices;
    Result := CustomMessage('MoveFailed');
  end;
end;

function ErrorText(Code: String): String;
begin
  if (Code = 'E_ALREADY_INSTALLED') or (Code = 'E_DATA_EXISTS') or (Code = 'E_API_PORT_IN_USE') or
     (Code = 'E_PG_PORT_IN_USE') or (Code = 'E_HEALTH') or (Code = 'E_BOOTSTRAP_USERNAME') or
     (Code = 'E_BOOTSTRAP_PASSWORD') or (Code = 'E_BOOTSTRAP_BACKUP_DIR') or (Code = 'E_BACKUP') or
     (Code = 'E_MIGRATION') or (Code = 'E_RESTORE_FILE') or (Code = 'E_RESTORE_CORRUPT') or
     (Code = 'E_RESTORE_CODE') or (Code = 'E_RESTORE_NEWER') or (Code = 'E_RESTORE') then
    Result := CustomMessage('Err_' + Code)
  else
    Result := CustomMessage('Err_Generic');
end;

{ Agency and manager for the setup helper. UTF-8 file in setup's private temporary folder;
  the helper deletes it as soon as it has read it (it holds the manager's password, or the code of the backups). }
function WriteBootstrap: String;
var
  Lines: TArrayOfString;
begin
  Result := ExpandConstant('{tmp}\bootstrap.txt');
  { Pages never shown (some silent runs): read them now. }
  if AgencyName = '' then
  begin
    AgencyName := Trim(AgencyPage.Values[0]);
    ManagerName := Trim(AgencyPage.Values[1]);
    ManagerPassword := AgencyPage.Values[2];
  end;
  if BackupFolder = '' then
    BackupFolder := BackupPage.Values[0];
  if not DirExists(BackupFolder) then
    ForceDirectories(BackupFolder);
  { Restore as server: the agency and its manager come from the backup. }
  if IsRestoreMode then
  begin
    AgencyName := '';
    ManagerName := '';
    ManagerPassword := '';
  end;
  SetArrayLength(Lines, 6);
  Lines[0] := 'agencyName=' + AgencyName;
  Lines[1] := 'managerUsername=' + ManagerName;
  Lines[2] := 'managerPassword=' + ManagerPassword;
  Lines[3] := 'language=' + ActiveLanguage;
  Lines[4] := 'backupDir=' + BackupFolder;
  Lines[5] := 'backupCode=';
  if RestoreIsLocked then
    Lines[5] := Lines[5] + CleanBackupCode(RestoreCodePage.Values[0]);
  SaveStringsToUTF8File(Result, Lines, False);
end;

procedure RunProvision;
var
  Code, I, UrlCount: Integer;
  Params, Ini, ErrCode, Step, Urls: String;
begin
  ProvisionRan := True;
  if IsUpgrade then
    WizardForm.StatusLabel.Caption := CustomMessage('Updating')
  else if IsRestoreMode then
    WizardForm.StatusLabel.Caption := CustomMessage('Restoring')
  else
    WizardForm.StatusLabel.Caption := CustomMessage('Configuring');
  Ini := ResultIni;
  DeleteFile(Ini);
  Params := '"' + ExpandConstant('{app}\server\dist\setup\cli.js') + '"';
  if IsUpgrade then
    Params := Params + ' upgrade --app-dir "' + ExpandConstant('{app}') + '"'
  else
    Params := Params + ' provision --app-dir "' + ExpandConstant('{app}') + '"' +
      ' --data-dir "' + DataDir + '"' + ' --port ' + Trim(PortPage.Values[0]);
  if IsRestoreMode then
    Params := Params + ' --restore-file "' + RestorePage.Values[0] + '"';
  Params := Params + ' --result "' + AddBackslash(DataDir) + 'setup-result.json"';
  if ExpandConstant('{param:SIMULATEFAIL|}') <> '' then
    Params := Params + ' --simulate-failure-at ' + ExpandConstant('{param:SIMULATEFAIL|}');
  { Logged before the bootstrap file is added: the log never shows where the password is. }
  Log('Setup helper: node ' + Params);
  if NeedsBootstrap then
  begin
    Log('Agency name (' + IntToStr(Length(AgencyName)) + ' characters): ' + AgencyName);
    Params := Params + ' --bootstrap "' + WriteBootstrap + '"';
  end;
  { Through cmd.exe so that any crash message of the helper itself lands in a log file. }
  ForceDirectories(AddBackslash(DataDir) + 'logs');
  Params := '/S /C ""' + ExpandConstant('{app}\server\node.exe') + '" ' + Params + ' 2>"' +
    AddBackslash(DataDir) + 'logs\setup-helper-errors.log""';
  if not Exec(ExpandConstant('{cmd}'), Params, ExpandConstant('{app}\server'), SW_HIDE,
    ewWaitUntilTerminated, Code) then
    Code := -1;
  DeleteFile(ExpandConstant('{tmp}\bootstrap.txt'));
  { The helper removes the backup it opened; this is for a helper that was stopped. }
  DelTree(AddBackslash(DataDir) + 'restore-work', True, True, True);
  Log('Setup helper exit code: ' + IntToStr(Code));

  { An update is finished when the helper has removed its marker: from then on never go back. }
  if (GetIniString('result', 'ok', '0', Ini) = '1') and ((Code = 0) or (IsUpgrade and (not FileExists(MarkerFile)))) then
  begin
    if IsUpgrade then
    begin
      ForgetOldProgram;
      ResultPage.Caption := CustomMessage('UpdateDoneTitle');
    end;
    if IsRestoreMode then
      ResultPage.Caption := CustomMessage('RestoreDoneTitle');
    Urls := '';
    UrlCount := StrToIntDef(GetIniString('result', 'urlCount', '0', Ini), 0);
    for I := 0 to UrlCount - 1 do
      Urls := Urls + '    ' + GetIniString('result', 'url' + IntToStr(I), '', Ini) + #13#10;
    ResultText := CustomMessage('DoneLocal') + #13#10 + '    ' + GetIniString('result', 'localUrl', '', Ini) + #13#10#13#10 +
      CustomMessage('DoneAddress') + #13#10 + Urls + #13#10 +
      CustomMessage('DoneFingerprint') + #13#10 + '    ' + GetIniString('result', 'fingerprint', '', Ini) + #13#10#13#10 +
      AddBackslash(DataDir) + 'setup-result.json';
    if IsRestoreMode then
      ResultText := CustomMessage('RestoreDoneNote') + #13#10#13#10 + ResultText;
    Log('Setup OK. ' + ResultText);
    { Phase 8A: the manager's recovery code, shown once (new server only; never written to the log). }
    if GetIniString('result', 'recovery', '', Ini) <> '' then
      ResultText := CustomMessage('DoneRecovery') + #13#10 + '    ' + GetIniString('result', 'recovery', '', Ini) + #13#10#13#10 + ResultText;
  end
  else
  begin
    ProvisionFailed := True;
    ErrCode := GetIniString('result', 'code', 'E_SETUP_HELPER', Ini);
    Step := GetIniString('result', 'step', '-', Ini);
    if IsUpgrade then
    begin
      WizardForm.StatusLabel.Caption := CustomMessage('RollingBack');
      RollbackFailed := not RollBackUpdate;
      ResultPage.Caption := CustomMessage('UpdateFailTitle');
      if RollbackFailed then
        ResultPage.Description := CustomMessage('UpdateFailDown')
      else
        ResultPage.Description := CustomMessage('UpdateFailDesc');
    end
    else
    begin
      ResultPage.Caption := CustomMessage('FailTitle');
      ResultPage.Description := CustomMessage('FailDesc');
    end;
    ResultText := ErrorText(ErrCode) + #13#10#13#10 + FmtMessage(CustomMessage('FailCode'), [ErrCode, Step]) + #13#10 +
      FmtMessage(CustomMessage('FailLog'), [AddBackslash(DataDir) + 'logs\setup.log']);
    if IsUpgrade then
      ResultText := ResultPage.Description + #13#10#13#10 + ResultText;
    Log('Setup FAILED: ' + ErrCode + ' at ' + Step);
    SuppressibleMsgBox(ResultText, mbCriticalError, MB_OK, IDOK);
  end;
end;

function LeftoverName(I: Integer): String;
begin
  case I of
    0: Result := 'server';
    1: Result := 'pgsql';
    2: Result := 'service';
  else
    Result := 'desktop';
  end;
end;

procedure CurStepChanged(CurStep: TSetupStep);
begin
  if (CurStep = ssPostInstall) and IsServerMode then
    RunProvision;
end;

procedure CurPageChanged(CurPageID: Integer);
begin
  if CurPageID = ResultPage.ID then
    ResultPage.RichEditViewer.Text := ResultText;
end;

{ What a cut update can leave behind goes with the program. Never through [UninstallDelete]: Inno Setup also
  runs that section when an installation stops while copying, and it would delete the old program kept aside. }
procedure CurUninstallStepChanged(CurUninstallStep: TUninstallStep);
var
  Dir: String;
  I: Integer;
begin
  if CurUninstallStep <> usUninstall then Exit;
  Dir := ExpandConstant('{app}');
  for I := 0 to 3 do
  begin
    DelTree(Dir + '\' + LeftoverName(I) + '.prev', True, True, True);
    DelTree(Dir + '\' + LeftoverName(I) + '.failed', True, True, True);
  end;
  DeleteFile(Dir + '\update-pending.json');
  DeleteFile(Dir + '\update-pending.json.new');
  DeleteFile(Dir + '\update-started.txt');
end;

{ Non-zero exit code for automated tests when the server could not be set up: 10, or 11 when the old
  program could not be put back to work after a failed update. }
function GetCustomSetupExitCode: Integer;
begin
  if RollbackFailed then
    Result := 11
  else if ProvisionFailed then
    Result := 10
  else
    Result := 0;
end;

{ After a failed FIRST installation, remove the installed files too, so nothing is left behind.
  Never after a failed update: the existing installation and its data must stay. An update closed or
  stopped before its end (Cancel, a file that cannot be copied) goes back to the old program here. }
procedure DeinitializeSetup;
var
  Code: Integer;
begin
  if OldProgramAside then
  begin
    RollbackFailed := not RollBackUpdate;
    if not WizardSilent then
    begin
      if RollbackFailed then
        MsgBox(CustomMessage('UpdateFailDown'), mbError, MB_OK)
      else
        MsgBox(CustomMessage('UpdateFailDesc'), mbInformation, MB_OK);
    end;
  end;
  if ProvisionFailed and (not IsUpgrade) then
    Exec(ExpandConstant('{uninstallexe}'), '/VERYSILENT /SUPPRESSMSGBOXES /NORESTART', '', SW_HIDE, ewNoWait, Code);
end;
