package com.obsidiannotes.app.ui.navigation

import android.net.Uri
import androidx.compose.runtime.Composable
import androidx.navigation.NavType
import androidx.navigation.compose.NavHost
import androidx.navigation.compose.composable
import androidx.navigation.compose.rememberNavController
import androidx.navigation.navArgument
import com.obsidiannotes.app.ui.screens.backup.BackupSettingsScreen
import com.obsidiannotes.app.ui.screens.editor.NoteEditorScreen
import com.obsidiannotes.app.ui.screens.notelist.NoteListScreen
import com.obsidiannotes.app.ui.screens.sync.SyncSettingsScreen
import com.obsidiannotes.app.ui.screens.vault.VaultSelectionScreen

object Routes {
    const val VAULT = "vault"
    const val NOTES = "notes"
    const val SYNC = "sync"
    const val BACKUP = "backup"
    const val EDITOR = "editor/{uri}/{isFolder}"

    fun editor(uri: String, isFolder: Boolean = false): String {
        val encoded = Uri.encode(uri)
        return "editor/$encoded/$isFolder"
    }
}

/**
 * The whole app's navigation graph. The flow is:
 *
 *  1. VAULT  -> choose (or auto-resume) a vault folder
 *  2. NOTES  -> the file explorer of the vault
 *  3. EDITOR -> edit or preview a single markdown note
 */
@Composable
fun AppNavigation() {
    val navController = rememberNavController()

    NavHost(navController = navController, startDestination = Routes.VAULT) {

        composable(Routes.VAULT) {
            VaultSelectionScreen(
                onVaultReady = { navController.navigate(Routes.NOTES) { popUpTo(Routes.VAULT) } }
            )
        }

        composable(Routes.NOTES) {
            NoteListScreen(
                onNoteClick = { node ->
                    navController.navigate(Routes.editor(node.uri, node.isDirectory))
                },
                onChangeVault = {
                    navController.navigate(Routes.VAULT) {
                        popUpTo(Routes.NOTES) { inclusive = true }
                    }
                },
                onOpenSync = { navController.navigate(Routes.SYNC) },
                onOpenBackup = { navController.navigate(Routes.BACKUP) },
            )
        }

        composable(Routes.SYNC) {
            SyncSettingsScreen(onBack = { navController.popBackStack() })
        }

        composable(Routes.BACKUP) {
            BackupSettingsScreen(onBack = { navController.popBackStack() })
        }

        composable(
            route = Routes.EDITOR,
            arguments = listOf(
                navArgument("uri") { type = NavType.StringType },
                navArgument("isFolder") { type = NavType.BoolType },
            ),
        ) { backStackEntry ->
            val uri = Uri.decode(backStackEntry.arguments?.getString("uri").orEmpty())
            val isFolder = backStackEntry.arguments?.getBoolean("isFolder") ?: false
            NoteEditorScreen(
                targetUri = uri,
                isFolder = isFolder,
                onBack = { navController.popBackStack() },
                onOpenNote = { openedUri ->
                    navController.navigate(Routes.editor(openedUri, false))
                },
            )
        }
    }
}
