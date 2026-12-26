use crate::model::Profile;
use std::{fs, path::PathBuf};
use tauri::Manager;

const SERVICE: &str = "app.heydb.desktop";
static STORAGE_LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());
fn path(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    let dir = app
        .path()
        .app_data_dir()
        .map_err(|_| "Cannot locate application settings.")?;
    fs::create_dir_all(&dir).map_err(|_| "Cannot create application settings directory.")?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(&dir, fs::Permissions::from_mode(0o700))
            .map_err(|_| "Cannot protect settings directory.")?;
    }
    Ok(dir.join("connections.json"))
}
fn read(app: &tauri::AppHandle) -> Result<Vec<Profile>, String> {
    let file = path(app)?;
    if !file.exists() {
        return Ok(vec![]);
    }
    serde_json::from_slice(&fs::read(file).map_err(|_| "Cannot read saved connections.")?).map_err(
        |_| "Saved connections could not be read. Your settings have not been overwritten.".into(),
    )
}
fn write(app: &tauri::AppHandle, profiles: &[Profile]) -> Result<(), String> {
    let file = path(app)?;
    let temp = file.with_extension("json.tmp");
    fs::write(
        &temp,
        serde_json::to_vec_pretty(profiles).map_err(|_| "Cannot encode settings.")?,
    )
    .map_err(|_| "Cannot save connections.")?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(&temp, fs::Permissions::from_mode(0o600))
            .map_err(|_| "Cannot protect saved connections.")?;
    }
    fs::rename(temp, file).map_err(|_| "Cannot finish saving connections.".into())
}
fn check_destination(profiles: &[Profile], target: &Profile) -> Result<(), String> {
    if profiles.iter().any(|saved| {
        saved.id == target.id
            && saved.remember_password
            && saved.host == target.host
            && saved.port == target.port
            && saved.username == target.username
            && saved.database == target.database
            && saved.tls == target.tls
    }) {
        Ok(())
    } else {
        Err("Enter the password again for this connection.".into())
    }
}
pub fn password(app: &tauri::AppHandle, profile: &Profile) -> Result<String, String> {
    let _guard = STORAGE_LOCK.lock().map_err(|_| "Settings are busy.")?;
    check_destination(&read(app)?, profile)?;
    keyring::Entry::new(SERVICE, &profile.id)
        .map_err(|_| "Credential storage is unavailable.")?
        .get_password()
        .map_err(|_| "The saved password is unavailable. Enter it again to connect.".into())
}
#[tauri::command]
pub fn list_profiles(app: tauri::AppHandle) -> Result<Vec<Profile>, String> {
    let _guard = STORAGE_LOCK.lock().map_err(|_| "Settings are busy.")?;
    read(&app)
}
#[tauri::command]
pub fn save_profile(
    app: tauri::AppHandle,
    profile: Profile,
    password: Option<String>,
) -> Result<(), String> {
    let _guard = STORAGE_LOCK.lock().map_err(|_| "Settings are busy.")?;
    profile.validate()?;
    let mut profiles = read(&app)?;
    if profile.remember_password {
        if password.is_none() {
            check_destination(&profiles, &profile)?;
        }
        if let Some(secret) = password {
            let entry = keyring::Entry::new(SERVICE, &profile.id)
                .map_err(|_| "Credential storage is unavailable.")?;
            entry.set_password(&secret).map_err(|_| {
                "Could not store the password in the operating system's credential store."
            })?;
        }
        profiles.retain(|p| p.id != profile.id);
    } else {
        remove_profile(&mut profiles, &profile.id, forget_password)?;
    }
    profiles.push(profile);
    write(&app, &profiles)
}
fn forget_password(id: &str) -> keyring::Result<()> {
    keyring::Entry::new(SERVICE, id)?.delete_credential()
}
fn remove_profile(
    profiles: &mut Vec<Profile>,
    id: &str,
    delete_password: impl FnOnce(&str) -> keyring::Result<()>,
) -> Result<(), String> {
    if profiles.iter().any(|p| p.id == id && p.remember_password) {
        match delete_password(id) {
            Ok(()) | Err(keyring::Error::NoEntry) => {}
            Err(_) => {
                return Err("Could not remove the saved password from credential storage.".into())
            }
        }
    }
    profiles.retain(|p| p.id != id);
    Ok(())
}
pub fn delete_profile(app: &tauri::AppHandle, id: &str) -> Result<(), String> {
    let _guard = STORAGE_LOCK.lock().map_err(|_| "Settings are busy.")?;
    uuid::Uuid::parse_str(id).map_err(|_| "Invalid connection ID.")?;
    let mut profiles = read(app)?;
    remove_profile(&mut profiles, id, forget_password)?;
    write(app, &profiles)
}

#[cfg(test)]
mod tests {
    use super::*;
    fn saved_profile() -> Profile {
        Profile {
            id: uuid::Uuid::new_v4().to_string(),
            name: "Original".into(),
            host: "localhost".into(),
            username: "reader".into(),
            port: 5432,
            database: "store".into(),
            tls: "verify-full".into(),
            read_only: true,
            direct_writes: false,
            remember_password: true,
        }
    }

    #[test]
    fn direct_writes_are_opt_in_and_survive_reloading() {
        let mut saved = serde_json::to_value(saved_profile()).unwrap();
        saved.as_object_mut().unwrap().remove("directWrites");
        for read_only in [true, false] {
            saved["readOnly"] = read_only.into();
            let profile: Profile = serde_json::from_value(saved.clone()).unwrap();
            assert_eq!(profile.read_only, read_only);
            assert!(!profile.direct_writes);
        }
        saved["directWrites"] = true.into();
        let direct: Profile = serde_json::from_value(saved.clone()).unwrap();
        assert!(direct.direct_writes);
        assert_eq!(serde_json::to_value(direct).unwrap(), saved);
    }

    #[test]
    fn deleting_a_profile_forgets_only_its_own_password() {
        let entry =
            keyring::Entry::new_with_credential(Box::<keyring::mock::MockCredential>::default());
        entry.set_password("test").unwrap();
        let saved = saved_profile();
        let other = saved_profile();
        let mut profiles = vec![saved.clone(), other.clone()];
        remove_profile(&mut profiles, &saved.id, |id| {
            assert_eq!(id, saved.id);
            entry.delete_credential()
        })
        .unwrap();
        assert!(matches!(entry.get_password(), Err(keyring::Error::NoEntry)));
        assert_eq!(profiles.len(), 1);
        assert_eq!(profiles[0].id, other.id);
    }

    #[test]
    fn deletion_is_retryable_if_the_credential_store_fails() {
        let saved = saved_profile();
        let mut profiles = vec![saved.clone()];
        let result = remove_profile(&mut profiles, &saved.id, |_| {
            Err(keyring::Error::Invalid("test".into(), "unavailable".into()))
        });
        assert!(result.is_err());
        assert_eq!(profiles.len(), 1);
        remove_profile(&mut profiles, &saved.id, |_| Err(keyring::Error::NoEntry)).unwrap();
        assert!(profiles.is_empty());
    }

    #[test]
    fn credentials_are_bound_to_the_saved_destination() {
        let saved = saved_profile();
        let profiles = std::slice::from_ref(&saved);
        let mut target = saved.clone();
        target.name = "Renamed".into();
        target.read_only = false;
        assert!(check_destination(profiles, &target).is_ok());
        for target in [
            Profile {
                host: "elsewhere".into(),
                ..saved.clone()
            },
            Profile {
                port: 6543,
                ..saved.clone()
            },
            Profile {
                database: "other".into(),
                ..saved.clone()
            },
            Profile {
                username: "other".into(),
                ..saved.clone()
            },
            Profile {
                tls: "require".into(),
                ..saved.clone()
            },
            Profile {
                tls: "disable".into(),
                ..saved.clone()
            },
            Profile {
                id: uuid::Uuid::new_v4().to_string(),
                ..saved.clone()
            },
        ] {
            assert!(check_destination(profiles, &target).is_err());
        }
    }
}
