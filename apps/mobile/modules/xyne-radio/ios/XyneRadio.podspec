Pod::Spec.new do |s|
  s.name           = 'XyneRadio'
  s.version        = '1.0.0'
  s.summary        = 'Xyne Radio: a radio button that fills and hollows into its dot.'
  s.description    = 'Xyne Radio: a radio button that fills and hollows into its dot.'
  s.license        = 'UNLICENSED'
  s.author         = 'Xyne'
  s.homepage       = 'https://xyne.io'
  s.platforms      = { :ios => '16.4' }
  s.source         = { git: '' }
  s.static_framework = true

  s.dependency 'ExpoModulesCore'

  s.source_files = '**/*.{h,m,swift}'
  s.pod_target_xcconfig = {
    'DEFINES_MODULE' => 'YES'
  }
end
