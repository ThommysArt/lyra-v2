package expo.modules.lyraengine
import android.content.*
import android.service.quicksettings.*
import android.os.Build
import android.app.PendingIntent

class LyraTile:TileService(){
 override fun onStartListening(){super.onStartListening();qsTile?.apply{state=if(LyraService.running)Tile.STATE_ACTIVE else Tile.STATE_INACTIVE;updateTile()}}
 override fun onClick(){super.onClick();if(LyraService.running){getSharedPreferences("lyra",0).edit().putBoolean("enabled",false).apply();stopService(Intent(this,LyraService::class.java))}else{
  // Open onboarding when permissions are missing rather than failing silently from the tile.
  if(Build.VERSION.SDK_INT>=37&&checkSelfPermission("android.permission.ACCESS_LOCAL_NETWORK")!=android.content.pm.PackageManager.PERMISSION_GRANTED){val intent=packageManager.getLaunchIntentForPackage(packageName)!!;if(Build.VERSION.SDK_INT>=34)startActivityAndCollapse(PendingIntent.getActivity(this,2,intent,PendingIntent.FLAG_IMMUTABLE))else @Suppress("DEPRECATION") startActivityAndCollapse(intent)}else try{LyraService.start(this)}catch(_:Exception){}
 };onStartListening()}
}
